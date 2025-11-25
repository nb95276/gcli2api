import { pool } from './pool.js';
import { logger } from '../logger.js';

const ACQUIRE_SQL =
  'SELECT pg_advisory_lock(hashtext($1), hashtext($2))';
const RELEASE_SQL =
  'SELECT pg_advisory_unlock(hashtext($1), hashtext($2))';

export async function withAccountLock<T>(
  accountId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const keyA = accountId;
  const keyB = `${accountId}:refresh`;
  try {
    await client.query(ACQUIRE_SQL, [keyA, keyB]);
    return await fn();
  } finally {
    try {
      await client.query(RELEASE_SQL, [keyA, keyB]);
    } catch (error) {
      logger.warn(
        { err: error, accountId },
        'Failed to release advisory lock for account',
      );
    } finally {
      client.release();
    }
  }
}
