import { URL } from 'node:url';
import { config } from '../config.js';
import {
  createAuthSession,
  consumeSession,
  purgeExpiredSessions,
} from '../db/sessionRepository.js';
import { upsertTokens } from '../db/tokenRepository.js';
import type { AccountRecord } from '../db/accountRepository.js';
import {
  buildAuthLink,
  exchangeCodeForTokens,
  fetchUserInfo,
} from '../auth/googleOauth.js';
import type { UserInfo } from '../auth/googleOauth.js';
import { AccountService } from './accountService.js';
import { HttpError, assertCondition } from '../utils/errors.js';
import { CodeAssistHttpClient } from '../gemini/codeAssistClient.js';
import { ensureProjectProvisioned } from '../gemini/projectProvisioner.js';
import { buildGeminiUserAgent } from '../utils/userAgent.js';
import { logger } from '../logger.js';
import { TokenService } from './tokenService.js';
import { ProjectAutomationService } from './projectAutomationService.js';
import { normalizeTierId } from '../utils/tierPreference.js';
import { UserTierId } from '../gemini/codeAssistTypes.js';

export interface StartAuthResponse {
  sessionId: string;
  authUrl: string;
  redirectUri: string;
  state: string;
  expiresAt: string;
}

export interface CompleteAuthResponse {
  accountId: string;
  projectId: string | null;
  userTier: string;
  userEmail?: string | null;
}

export class AuthService {
  private readonly tokenService = new TokenService();
  private readonly projectAutomation = new ProjectAutomationService();

  constructor(private readonly accounts = new AccountService()) {}

  async startAuthentication(accountId: string): Promise<StartAuthResponse> {
    const account = await this.accounts.resolveAccount(accountId);
    logger.info(
      { accountId: account.id, label: account.label },
      'Starting OAuth login flow',
    );
    await this.accounts.setStatus(account.id, 'auth_link', '正在生成授权链接…');
    const payload = await buildAuthLink({
      sessionTtlMs: config.sessionTtlMinutes * 60 * 1000,
    });
    await purgeExpiredSessions();
    await createAuthSession({
      id: payload.sessionId,
      accountId: account.id,
      redirectUri: payload.redirectUri,
      state: payload.state,
      expiresAt: payload.expiresAt,
    });
    await this.accounts.setStatus(account.id, null, null);
    return {
      sessionId: payload.sessionId,
      authUrl: payload.authUrl,
      redirectUri: payload.redirectUri,
      state: payload.state,
      expiresAt: payload.expiresAt.toISOString(),
    };
  }

  async completeAuthentication(params: {
    accountId: string;
    sessionId: string;
    callbackUrl: string;
  }): Promise<CompleteAuthResponse> {
    const account = await this.accounts.resolveAccount(params.accountId);
    logger.info(
      { accountId: account.id, label: account.label },
      'Completing OAuth callback',
    );
    await this.accounts.setStatus(account.id, 'verifying', '正在校验 OAuth 回调…');
    const session = await consumeSession(params.sessionId);
    if (!session) {
      throw new HttpError('Session not found or already consumed', 410);
    }
    if (session.account_id !== account.id) {
      throw new HttpError('Session does not match account', 400);
    }
    if (session.expires_at.getTime() < Date.now()) {
      throw new HttpError('Session expired', 410);
    }

    const callback = parseCallbackUrl(params.callbackUrl);
    if (callback.state !== session.state) {
      throw new HttpError('State mismatch. Please restart login.', 400);
    }
    if (callback.error) {
      throw new HttpError(
        `Google OAuth error: ${callback.error_description ?? callback.error}`,
        400,
      );
    }
    assertCondition(callback.code, 'Authorization code missing in callback');

    try {
      await this.accounts.setStatus(
        account.id,
        'token_exchange',
        '正在交换并写入刷新令牌…',
      );

      const tokenResponse = await exchangeCodeForTokens({
        code: callback.code,
        redirectUri: session.redirect_uri,
        proxyUrl: account.proxy_url ?? undefined,
      });
      if (!tokenResponse.refresh_token) {
        throw new HttpError(
          'Google did not return a refresh token. Ensure consent screen allows offline access.',
          400,
        );
      }

      const expiresAt = new Date(Date.now() + tokenResponse.expires_in * 1000);
      await upsertTokens(account.id, {
        accessToken: tokenResponse.access_token,
        refreshToken: tokenResponse.refresh_token,
        scope: tokenResponse.scope,
        tokenType: tokenResponse.token_type,
        expiresAt,
        raw: tokenResponse,
      });

      const userInfo = await fetchUserInfo(
        tokenResponse.access_token,
        account.proxy_url ?? undefined,
      );

      const result = await this.finalizeAccountSetup(account, {
        accessToken: tokenResponse.access_token,
        userEmail: userInfo.email ?? null,
      });
      await this.accounts.setStatus(account.id, null, null);
      return result;
    } catch (error) {
      logger.error(
        { err: error, accountId: account.id },
        'OAuth callback failed',
      );
      await this.accounts.setStatus(
        account.id,
        'error',
        error instanceof Error ? error.message : '未知错误',
      );
      throw error;
    }
  }

  async repairAuthorization(accountId: string): Promise<CompleteAuthResponse> {
    const account = await this.accounts.resolveAccount(accountId);
    logger.info(
      { accountId: account.id, label: account.label },
      'Starting account repair workflow',
    );
    await this.accounts.setStatus(
      account.id,
      'repair',
      '正在修复该账户的权限与服务配置…',
    );
    try {
      const proxyUrl = account.proxy_url ?? undefined;
      const accessToken = await this.tokenService.getValidAccessToken(
        account.id,
        proxyUrl,
      );
      const userInfo = (await fetchUserInfo(
        accessToken,
        proxyUrl,
      ).catch(() => null)) as UserInfo | null;
      const result = await this.finalizeAccountSetup(account, {
        accessToken,
        userEmail: userInfo?.email ?? account.user_email ?? null,
      });
      await this.accounts.setStatus(account.id, null, null);
      return result;
    } catch (error) {
      logger.error(
        { err: error, accountId: account.id },
        'Account repair failed',
      );
      await this.accounts.setStatus(
        account.id,
        'error',
        error instanceof Error ? error.message : '未知错误',
      );
      throw error;
    }
  }

  private async finalizeAccountSetup(
    account: AccountRecord,
    options?: { accessToken?: string; userEmail?: string | null },
  ): Promise<CompleteAuthResponse> {
    const proxyUrl = account.proxy_url ?? undefined;
    const accessToken =
      options?.accessToken ??
      (await this.tokenService.getValidAccessToken(account.id, proxyUrl));

    const tierPreference = normalizeTierId(account.preferred_tier);

    await this.accounts.setStatus(
      account.id,
      'project_scan',
      '正在枚举可用的 GCP 项目…',
    );
    const project = await this.projectAutomation.selectProject({
      accessToken,
      desiredProjectId: account.desired_project_id,
      fallbackProjectId: account.project_id,
      proxyUrl,
      allowAutoDetection: true,
    });

    await this.accounts.setStatus(
      account.id,
      'api_enable',
      `正在为 ${project.projectId} 自动启用 Gemini API…`,
    );
    await this.projectAutomation.ensureRequiredServices({
      accessToken,
      projectId: project.projectId,
      projectNumber: project.projectNumber,
      proxyUrl,
    });

    const userAgent = buildGeminiUserAgent();
    const client = new CodeAssistHttpClient(
      () => this.tokenService.getValidAccessToken(account.id, proxyUrl),
      { proxyUrl, userAgent },
    );
    await this.accounts.setStatus(
      account.id,
      'provisioning',
      '正在初始化 Cloud Code 项目…',
    );
    const provision = await ensureProjectProvisioned(
      client,
      project.projectId,
      tierPreference,
    );
    const resolvedProjectId = provision.projectId ?? project.projectId;
    await this.accounts.touchMetadata(account.id, {
      projectId: resolvedProjectId,
      userTier: provision.userTier,
      email: options?.userEmail ?? undefined,
    });
    logger.info(
      {
        accountId: account.id,
        label: account.label,
        projectId: resolvedProjectId,
        userTier: provision.userTier,
        tierPreference: tierPreference ?? null,
        projectSource: project.source,
      },
      'Gemini account provisioning completed',
    );
    return {
      accountId: account.id,
      projectId: resolvedProjectId,
      userTier: provision.userTier,
      userEmail: options?.userEmail ?? account.user_email ?? null,
    };
  }
}

function parseCallbackUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError('Invalid callback URL', 400);
  }
  const params = url.searchParams;
  return {
    code: params.get('code'),
    state: params.get('state'),
    scope: params.get('scope'),
    error: params.get('error'),
    error_description: params.get('error_description'),
  };
}

