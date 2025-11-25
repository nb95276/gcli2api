import { pool } from './pool.js';

export interface TokenRecord {
  account_id: string;
  access_token: string | null;
  refresh_token: string;
  scope: string | null;
  token_type: string | null;
  expires_at: Date | null;
  raw_tokens: unknown;
  updated_at: Date;
}

export interface StoredTokenPayload {
  accessToken?: string | null;
  refreshToken: string;
  scope?: string;
  tokenType?: string;
  expiresAt: Date;
  raw: unknown;
}

export async function upsertTokens(
  accountId: string,
  payload: StoredTokenPayload,
): Promise<TokenRecord> {
  const result = await pool.query<TokenRecord>(
    `
      INSERT INTO account_tokens (account_id, access_token, refresh_token, scope, token_type, expires_at, raw_tokens)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (account_id)
      DO UPDATE SET
        access_token = EXCLUDED.access_token,
        refresh_token = EXCLUDED.refresh_token,
        scope = EXCLUDED.scope,
        token_type = EXCLUDED.token_type,
        expires_at = EXCLUDED.expires_at,
        raw_tokens = EXCLUDED.raw_tokens,
        updated_at = now()
      RETURNING *
    `,
    [
      accountId,
      payload.accessToken ?? null,
      payload.refreshToken,
      payload.scope ?? null,
      payload.tokenType ?? null,
      payload.expiresAt.toISOString(),
      payload.raw,
    ],
  );
  return result.rows[0]!;
}

export async function getTokens(
  accountId: string,
): Promise<TokenRecord | null> {
  const result = await pool.query<TokenRecord>(
    `SELECT * FROM account_tokens WHERE account_id = $1`,
    [accountId],
  );
  return result.rows[0] ?? null;
}
