import {
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  TOKEN_ENDPOINT,
} from '../auth/constants.js';
import { refreshAccessToken } from '../auth/googleOauth.js';
import { findAccountById } from '../db/accountRepository.js';
import { withAccountLock } from '../db/locks.js';
import { getTokens, upsertTokens } from '../db/tokenRepository.js';
import type { TokenRecord } from '../db/tokenRepository.js';
import { HttpError } from '../utils/errors.js';

const TOKEN_REFRESH_EARLY_MS = 60_000;

export class TokenService {
  async getValidAccessToken(
    accountId: string,
    proxyUrl?: string | null,
  ): Promise<string> {
    const cached = await getTokens(accountId);
    if (!cached) {
      throw new HttpError('Account has no stored credentials', 400);
    }
    if (hasFreshAccessToken(cached)) {
      return cached.access_token!;
    }

    return await withAccountLock(accountId, async () => {
      const latest = await getTokens(accountId);
      if (!latest) {
        throw new HttpError('Account has no stored credentials', 400);
      }
      if (hasFreshAccessToken(latest)) {
        return latest.access_token!;
      }

      const refreshed = await refreshAccessToken({
        refreshToken: latest.refresh_token,
        proxyUrl: proxyUrl ?? undefined,
      });
      if (!refreshed.access_token) {
        throw new HttpError('Failed to refresh access token', 502);
      }

      const expiresAt = new Date(Date.now() + refreshed.expires_in * 1000);
      await upsertTokens(accountId, {
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token ?? latest.refresh_token,
        scope: refreshed.scope ?? latest.scope ?? undefined,
        tokenType: refreshed.token_type ?? latest.token_type ?? undefined,
        expiresAt,
        raw: refreshed,
      });
      return refreshed.access_token;
    });
  }

  async importAuthorizedUserJson(
    accountId: string,
    rawPayload: unknown,
  ): Promise<void> {
    const account = await findAccountById(accountId);
    if (!account) {
      throw new HttpError('Account not found', 404);
    }
    const parsed = parseAuthorizedUserPayload(rawPayload);
    await upsertTokens(account.id, {
      accessToken: parsed.accessToken ?? null,
      refreshToken: parsed.refreshToken,
      scope: parsed.scope ?? undefined,
      tokenType: parsed.tokenType ?? undefined,
      expiresAt: parsed.expiresAt,
      raw: parsed.raw,
    });
  }

  async exportAuthorizedUserJson(
    accountId: string,
  ): Promise<Record<string, unknown>> {
    const account = await findAccountById(accountId);
    if (!account) {
      throw new HttpError('Account not found', 404);
    }
    const tokens = await getTokens(account.id);
    if (!tokens) {
      throw new HttpError('Account has no stored credentials', 404);
    }
    const scopes = tokens.scope
      ? tokens.scope
          .split(/\s+/)
          .map((value) => value.trim())
          .filter(Boolean)
      : undefined;
    return {
      type: 'authorized_user',
      client_id: OAUTH_CLIENT_ID,
      client_secret: OAUTH_CLIENT_SECRET,
      refresh_token: tokens.refresh_token,
      access_token: tokens.access_token ?? undefined,
      token: tokens.access_token ?? undefined,
      scope: tokens.scope ?? undefined,
      scopes,
      token_type: tokens.token_type ?? undefined,
      token_uri: TOKEN_ENDPOINT,
      project_id: account.project_id ?? undefined,
      expiry: tokens.expires_at ? tokens.expires_at.toISOString() : undefined,
      raw_tokens: tokens.raw_tokens ?? undefined,
    };
  }
}

interface AuthorizedUserPayload {
  refreshToken: string;
  accessToken?: string | null;
  scope?: string;
  tokenType?: string;
  expiresAt: Date;
  raw: Record<string, unknown>;
}

function parseAuthorizedUserPayload(rawPayload: unknown): AuthorizedUserPayload {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new HttpError('JSON body must be an object', 400);
  }
  const payload = rawPayload as Record<string, unknown>;
  const refreshToken = readString(
    payload['refresh_token'] ?? payload['refreshToken'],
    'refresh_token',
  );
  const clientId = readOptionalString(payload['client_id'] ?? payload['clientId']);
  if (clientId && clientId !== OAUTH_CLIENT_ID) {
    throw new HttpError('client_id does not match server OAuth client', 400);
  }
  const clientSecret = readOptionalString(
    payload['client_secret'] ?? payload['clientSecret'],
  );
  if (clientSecret && clientSecret !== OAUTH_CLIENT_SECRET) {
    throw new HttpError('client_secret does not match server OAuth client', 400);
  }
  const scope = coerceScope(payload['scope'], payload['scopes']);
  const accessToken = readOptionalString(
    payload['access_token'] ?? payload['token'],
  );
  const tokenType = readOptionalString(payload['token_type'] ?? payload['tokenType']);
  const expiresAt = coerceExpiry(
    payload['expiry'] ?? payload['expiry_date'] ?? payload['token_expiry'],
  );
  return {
    refreshToken,
    accessToken,
    scope,
    tokenType,
    expiresAt,
    raw: payload,
  };
}

function readString(value: unknown, field: string): string {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  throw new HttpError(`${field} is required`, 400);
}

function readOptionalString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return undefined;
}

function coerceScope(scopeValue: unknown, scopesValue: unknown): string | undefined {
  if (typeof scopeValue === 'string' && scopeValue.trim()) {
    return scopeValue.trim();
  }
  if (Array.isArray(scopesValue)) {
    const scoped = scopesValue
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter(Boolean);
    if (scoped.length > 0) {
      return scoped.join(' ');
    }
  }
  if (typeof scopesValue === 'string' && scopesValue.trim()) {
    return scopesValue.trim();
  }
  return undefined;
}

function coerceExpiry(value: unknown): Date {
  if (typeof value === 'string' && value.trim()) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      return date;
    }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      return date;
    }
  }
  // default to now so that token refresh happens immediately
  return new Date();
}

function hasFreshAccessToken(record: TokenRecord): boolean {
  return Boolean(
    record.access_token &&
      record.expires_at &&
      record.expires_at.getTime() - TOKEN_REFRESH_EARLY_MS > Date.now(),
  );
}
