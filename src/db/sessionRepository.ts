import { pool } from './pool.js';

export interface AuthSessionRecord {
  id: string;
  account_id: string;
  state: string;
  redirect_uri: string;
  created_at: Date;
  expires_at: Date;
}

export async function createAuthSession(record: {
  id: string;
  accountId: string;
  state: string;
  redirectUri: string;
  expiresAt: Date;
}): Promise<AuthSessionRecord> {
  const result = await pool.query<AuthSessionRecord>(
    `
      INSERT INTO auth_sessions (id, account_id, state, redirect_uri, expires_at)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `,
    [
      record.id,
      record.accountId,
      record.state,
      record.redirectUri,
      record.expiresAt.toISOString(),
    ],
  );
  return result.rows[0]!;
}

export async function consumeSession(
  sessionId: string,
): Promise<AuthSessionRecord | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const selectResult = await client.query<AuthSessionRecord>(
      `SELECT * FROM auth_sessions WHERE id = $1 FOR UPDATE`,
      [sessionId],
    );
    const session = selectResult.rows[0];
    if (!session) {
      await client.query('ROLLBACK');
      return null;
    }
    await client.query(`DELETE FROM auth_sessions WHERE id = $1`, [sessionId]);
    await client.query('COMMIT');
    return session;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function purgeExpiredSessions() {
  await pool.query(`DELETE FROM auth_sessions WHERE expires_at < now()`);
}
