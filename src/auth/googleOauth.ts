import { randomInt, randomUUID, randomBytes } from 'node:crypto';
import { URL, URLSearchParams } from 'node:url';
import fetch, { type Response as FetchResponse } from 'node-fetch';
import { AUTH_BASE_URL, OAUTH_CLIENT_ID, OAUTH_SCOPE, TOKEN_ENDPOINT, OAUTH_CLIENT_SECRET, USERINFO_ENDPOINT } from './constants.js';
import { getProxyAgent } from '../utils/proxy.js';
import { HttpError } from '../utils/errors.js';
import { buildGoogleApiHeaders } from '../utils/userAgent.js';
import { logger } from '../logger.js';

export interface AuthLinkOptions {
  sessionTtlMs: number;
}

export interface AuthLinkPayload {
  sessionId: string;
  authUrl: string;
  redirectUri: string;
  state: string;
  expiresAt: Date;
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  scope?: string;
  token_type: string;
  expires_in: number;
  id_token?: string;
}

export async function buildAuthLink(
  opts: AuthLinkOptions,
): Promise<AuthLinkPayload> {
  const sessionId = randomUUID();
  const state = randomBytes(32).toString('hex');
  const port = randomInt(20000, 65000);
  const redirectUri = `http://localhost:${port}/oauth2callback`;

  const url = new URL(AUTH_BASE_URL);
  url.searchParams.set('client_id', OAUTH_CLIENT_ID);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('scope', OAUTH_SCOPE.join(' '));
  url.searchParams.set('state', state);

  return {
    sessionId,
    authUrl: url.toString(),
    redirectUri,
    state,
    expiresAt: new Date(Date.now() + opts.sessionTtlMs),
  };
}

async function postForm(
  body: Record<string, string>,
  proxyUrl?: string,
): Promise<TokenResponse> {
  const headers = {
    ...buildGoogleApiHeaders(),
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  const res = await fetchWithRetry(() =>
    fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers,
      body: new URLSearchParams(body),
      agent: getProxyAgent(proxyUrl),
    }),
  );

  if (!res.ok) {
    const text = await res.text();
    throw new HttpError(
      `Google token endpoint error: ${res.status} ${res.statusText} - ${text}`,
      502,
    );
  }
  return (await res.json()) as TokenResponse;
}

export async function exchangeCodeForTokens(params: {
  code: string;
  redirectUri: string;
  proxyUrl?: string;
}): Promise<TokenResponse> {
  return await postForm(
    {
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      grant_type: 'authorization_code',
    },
    params.proxyUrl,
  );
}

export async function refreshAccessToken(params: {
  refreshToken: string;
  proxyUrl?: string;
}): Promise<TokenResponse> {
  return await postForm(
    {
      refresh_token: params.refreshToken,
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      grant_type: 'refresh_token',
    },
    params.proxyUrl,
  );
}

export interface UserInfo {
  email?: string;
}

export async function fetchUserInfo(
  accessToken: string,
  proxyUrl?: string,
): Promise<UserInfo> {
  const res = await fetchWithRetry(() =>
    fetch(USERINFO_ENDPOINT, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      agent: getProxyAgent(proxyUrl),
    }),
  );
  if (!res.ok) {
    return {};
  }
  return (await res.json()) as UserInfo;
}

const SOCKET_RETRY_ATTEMPTS = Math.max(
  0,
  Number(process.env['UPSTREAM_SOCKET_RETRY_ATTEMPTS'] ?? 0) || 0,
);
const SOCKET_RETRY_DELAY_MS = Math.max(
  0,
  Number(process.env['UPSTREAM_SOCKET_RETRY_DELAY_MS'] ?? 100) || 0,
);

async function fetchWithRetry(
  fn: () => Promise<FetchResponse>,
): Promise<FetchResponse> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= SOCKET_RETRY_ATTEMPTS) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (
        attempt === SOCKET_RETRY_ATTEMPTS ||
        !isRetriableSocketError(error)
      ) {
        break;
      }
      attempt += 1;
      if (SOCKET_RETRY_DELAY_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, SOCKET_RETRY_DELAY_MS));
      }
      logger.warn(
        {
          attempt,
          remaining: SOCKET_RETRY_ATTEMPTS - attempt,
          err: error instanceof Error ? error.message : String(error),
        },
        'Retrying Google OAuth request after socket error',
      );
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Google OAuth upstream socket error');
}

function isRetriableSocketError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string') {
    const upper = code.toUpperCase();
    return [
      'ECONNRESET',
      'ECONNREFUSED',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ETIMEDOUT',
      'EAI_AGAIN',
      'ECONNABORTED',
      'EPIPE',
      'ERR_SOCKET_CLOSED',
      'ERR_STREAM_PREMATURE_CLOSE',
    ].includes(upper);
  }
  const name = (error as { name?: unknown }).name;
  if (name === 'AbortError') {
    return true;
  }
  return false;
}
