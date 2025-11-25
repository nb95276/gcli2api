import { randomUUID } from 'node:crypto';
import type {
  CountTokensParameters,
  GenerateContentParameters,
  GenerateContentResponse,
} from '@google/genai';
import { AccountService } from './accountService.js';
import { TokenService } from './tokenService.js';
import {
  CodeAssistHttpClient,
  CodeAssistClientOptions,
} from '../gemini/codeAssistClient.js';
import {
  fromCountTokenResponse,
  fromGenerateContentResponse,
  toCountTokenRequest,
  toGenerateContentRequest,
} from '../gemini/converter.js';
import { HttpError } from '../utils/errors.js';
import { buildGeminiUserAgent } from '../utils/userAgent.js';
import { parseQuotaInfo } from '../utils/quotaParser.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { RequestStatsService } from './requestStatsService.js';
import type { QuotaInfo } from '../utils/quotaParser.js';

export class GeminiProxyService {
  private readonly tokenService = new TokenService();
  private readonly requestStats = new RequestStatsService();
  private readonly sessionId =
    process.env['CLI_SESSION_ID']?.trim() || randomUUID();
  constructor(private readonly accounts = new AccountService()) {}

  async generateContent(params: GenerateContentParameters) {
    if (!params.model) {
      throw new HttpError('model is required', 400);
    }
    const normalizedModel = normalizeModel(params.model);
    const lease = await this.accounts.getAccountForRequest(normalizedModel);
    const account = lease.account;
    const releaseLease = () =>
      this.accounts.releaseAccountLease(account.id, lease.leaseId);
    const methodName = 'generateContent';
    try {
      if (!account.project_id) {
        throw new HttpError(
          'Account is missing project metadata. Complete authentication again.',
          400,
        );
      }
      const userPromptId = randomUUID();
      const client = this.buildClient(account.id, {
        proxyUrl: account.proxy_url ?? undefined,
        userAgent: buildGeminiUserAgent(),
      });
      const caRequest = toGenerateContentRequest(
        { ...params, model: normalizedModel },
        userPromptId,
        account.project_id,
        this.sessionId,
      );
      try {
        const response = await client.generateContent(caRequest);
        await this.accounts.reportHealthy(account.id);
        this.requestStats.recordRequest({
          accountId: account.id,
          model: normalizedModel,
          method: methodName,
          isSuccess: true,
          statusCode: 200,
        });
        return fromGenerateContentResponse(response);
      } catch (error) {
        const handledError = await this.handleUpstreamError(account.id, error);
        this.requestStats.recordRequest({
          accountId: account.id,
          model: normalizedModel,
          method: methodName,
          isSuccess: false,
          statusCode: extractStatusCode(handledError),
        });
        throw handledError;
      }
    } finally {
      await releaseLease();
    }
  }

  async countTokens(
    params: CountTokensParameters,
  ) {
    if (!params.model) {
      throw new HttpError('model is required', 400);
    }
    const normalizedModel = normalizeModel(params.model);
    const lease = await this.accounts.getAccountForRequest(normalizedModel);
    const account = lease.account;
    const releaseLease = () =>
      this.accounts.releaseAccountLease(account.id, lease.leaseId);
    const methodName = 'countTokens';
    try {
      const client = this.buildClient(account.id, {
        proxyUrl: account.proxy_url ?? undefined,
        userAgent: buildGeminiUserAgent(),
      });
      const request = toCountTokenRequest({
        ...params,
        model: normalizedModel,
      });
      try {
        const response = await client.countTokens(request);
        await this.accounts.reportHealthy(account.id);
        this.requestStats.recordRequest({
          accountId: account.id,
          model: normalizedModel,
          method: methodName,
          isSuccess: true,
          statusCode: 200,
        });
        return fromCountTokenResponse(response);
      } catch (error) {
        const handledError = await this.handleUpstreamError(account.id, error);
        this.requestStats.recordRequest({
          accountId: account.id,
          model: normalizedModel,
          method: methodName,
          isSuccess: false,
          statusCode: extractStatusCode(handledError),
        });
        throw handledError;
      }
    } finally {
      await releaseLease();
    }
  }

  async streamGenerateContent(
    params: GenerateContentParameters,
  ): Promise<AsyncGenerator<GenerateContentResponse>> {
    if (!params.model) {
      throw new HttpError('model is required', 400);
    }
    const normalizedModel = normalizeModel(params.model);
    const lease = await this.accounts.getAccountForRequest(normalizedModel);
    const account = lease.account;
    let leaseReleased = false;
    const releaseLease = async () => {
      if (leaseReleased) return;
      leaseReleased = true;
      await this.accounts.releaseAccountLease(account.id, lease.leaseId);
    };
    if (!account.project_id) {
      await releaseLease();
      throw new HttpError(
        'Account is missing project metadata. Complete authentication again.',
        400,
      );
    }
    const userPromptId = randomUUID();
    const client = this.buildClient(account.id, {
      proxyUrl: account.proxy_url ?? undefined,
      userAgent: buildGeminiUserAgent(),
    });
    const caRequest = toGenerateContentRequest(
      { ...params, model: normalizedModel },
      userPromptId,
      account.project_id,
      this.sessionId,
    );
    const methodName = 'streamGenerateContent';
    try {
      const stream = await client.generateContentStream(caRequest);
      const self = this;
      const stats = this.requestStats;
      const accountId = account.id;
      const converter = async function* (): AsyncGenerator<
        GenerateContentResponse
      > {
        let isSuccess = false;
        let statusCode: number | null = null;
        try {
          for await (const chunk of stream) {
            yield fromGenerateContentResponse(chunk);
          }
          await self.accounts.reportHealthy(accountId);
          isSuccess = true;
          statusCode = 200;
        } catch (error) {
          const handledError = await self.handleUpstreamError(accountId, error);
          statusCode = extractStatusCode(handledError);
          throw handledError;
        } finally {
          stats.recordRequest({
            accountId,
            model: normalizedModel,
            method: methodName,
            isSuccess,
            statusCode,
          });
          await releaseLease();
        }
      };
      return converter();
    } catch (error) {
      await releaseLease();
      const handledError = await this.handleUpstreamError(account.id, error);
      this.requestStats.recordRequest({
        accountId: account.id,
        model: normalizedModel,
        method: methodName,
        isSuccess: false,
        statusCode: extractStatusCode(handledError),
      });
      throw handledError;
    }
  }

  private buildClient(accountId: string, options: CodeAssistClientOptions) {
    const provider = () =>
      this.tokenService.getValidAccessToken(accountId, options.proxyUrl);
    return new CodeAssistHttpClient(provider, options);
  }

  private async handleUpstreamError(
    accountId: string,
    error: unknown,
  ): Promise<Error> {
    if (!(error instanceof HttpError)) {
      return error instanceof Error
        ? error
        : new HttpError('Gemini upstream error', 500);
    }
    const httpErr = error as HttpError;
    const errorBody = httpErr.body;
    const parsedBody = httpErr.parsedBody;
    const detailedMessage =
      extractHttpErrorMessage(httpErr) ?? httpErr.message ?? 'Gemini upstream error';
    const statusCode =
      typeof httpErr.statusCode === 'number' ? httpErr.statusCode : 500;

    if (statusCode === 404) {
      logger.warn(
        { accountId, statusCode, message: detailedMessage },
        'Gemini model not found upstream',
      );
      return new HttpError(
        detailedMessage,
        statusCode,
        errorBody,
        parsedBody,
      );
    }

    if (isAuthFailure(httpErr)) {
      await this.accounts.reportError(accountId, statusCode, detailedMessage);
      logger.warn(
        { accountId, statusCode, message: detailedMessage },
        'Gemini upstream auth error',
      );
      return new HttpError(
        detailedMessage,
        statusCode,
        errorBody,
        parsedBody,
      );
    }

    if (statusCode === 429) {
      const quotaInfo = parseQuotaInfo(parsedBody ?? errorBody);
      const effectiveQuotaInfo: QuotaInfo = quotaInfo
        ? { ...quotaInfo }
        : {};
      let defaultCooldownApplied = false;
      if (!effectiveQuotaInfo.resetAt) {
        effectiveQuotaInfo.resetAt = new Date(
          Date.now() +
            config.quotaCooldownWithoutResetSeconds * 1000,
        );
        defaultCooldownApplied = true;
      }
      await this.accounts.reportQuotaError(
        accountId,
        statusCode,
        detailedMessage,
        effectiveQuotaInfo,
        { disableAccount: false },
      );
      logger.warn(
        {
          accountId,
          statusCode,
          quota: effectiveQuotaInfo,
          message: detailedMessage,
          defaultCooldownApplied,
        },
        'Gemini upstream quota error',
      );
      return new HttpError(
        detailedMessage,
        statusCode,
        errorBody,
        parsedBody,
      );
    }

    await this.accounts.reportError(accountId, statusCode, detailedMessage, {
      disableAccount: false,
    });
    logger.warn(
      { accountId, statusCode, message: detailedMessage },
      'Gemini upstream error',
    );
    return new HttpError(
      detailedMessage,
      statusCode,
      errorBody,
      parsedBody,
    );
  }
}

function normalizeModel(input: string): string {
  if (input.startsWith('models/')) {
    return input.slice('models/'.length);
  }
  return input;
}

function isAuthFailure(error: unknown): error is HttpError {
  return (
    error instanceof HttpError &&
    (error.statusCode === 401 || error.statusCode === 403)
  );
}

function extractHttpErrorMessage(error: {
  parsedBody?: unknown;
  body?: string;
}): string | null {
  const parsed = error.parsedBody;
  if (parsed && typeof parsed === 'object') {
    const body = parsed as { error?: { message?: string } };
    if (body.error?.message) {
      return body.error.message;
    }
  }
  if (typeof error.body === 'string') {
    try {
      const parsedBody = JSON.parse(error.body);
      if (
        parsedBody &&
        typeof parsedBody === 'object' &&
        parsedBody.error?.message
      ) {
        return parsedBody.error.message;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function extractStatusCode(error: unknown): number | null {
  if (
    error instanceof HttpError &&
    typeof error.statusCode === 'number' &&
    !Number.isNaN(error.statusCode)
  ) {
    return error.statusCode;
  }
  if (
    error &&
    typeof (error as { statusCode?: unknown }).statusCode === 'number' &&
    !Number.isNaN((error as { statusCode: number }).statusCode)
  ) {
    return (error as { statusCode: number }).statusCode;
  }
  return null;
}
