import { pool } from './pool.js';
import { logger } from '../logger.js';

const ACCOUNT_LEASE_CLEANUP_INTERVAL_MS = 60_000;
let lastLeaseCleanup = 0;
let leaseCleanupPromise: Promise<void> | null = null;

async function cleanupExpiredAccountLeases() {
  const now = Date.now();
  if (leaseCleanupPromise) {
    try {
      await leaseCleanupPromise;
    } catch {
      // already logged
    }
    return;
  }
  if (now - lastLeaseCleanup < ACCOUNT_LEASE_CLEANUP_INTERVAL_MS) {
    return;
  }
  leaseCleanupPromise = pool
    .query(`DELETE FROM account_leases WHERE expires_at <= now()`)
    .then(() => {
      lastLeaseCleanup = Date.now();
    })
    .catch((error) => {
      lastLeaseCleanup = 0;
      logger.warn(
        { err: error },
        'Failed to cleanup expired account leases',
      );
    })
    .finally(() => {
      leaseCleanupPromise = null;
    });
  await leaseCleanupPromise;
}

export interface AccountRecord {
  id: string;
  label: string;
  proxy_url: string | null;
  project_id: string | null;
  lease_id: string | null;
  lease_expires_at: Date | null;
  desired_project_id: string | null;
  preferred_tier: string | null;
  user_email: string | null;
  user_tier: string | null;
  is_enabled: boolean;
  is_healthy: boolean;
  last_error_code: number | null;
  last_error_message: string | null;
  last_error_at: Date | null;
  last_used_at: Date | null;
  quota_metric: string | null;
  quota_limit: number | null;
  quota_resets_at: Date | null;
  status_state: string | null;
  status_message: string | null;
  status_updated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface AccountWithTokenRecord extends AccountRecord {
  token_expires_at: Date | null;
  has_token: boolean;
}

export async function createAccount(
  id: string,
  label: string,
  proxyUrl?: string,
): Promise<AccountRecord> {
  const result = await pool.query<AccountRecord>(
    `
      INSERT INTO accounts (id, label, proxy_url)
      VALUES ($1, $2, $3)
      RETURNING *
    `,
    [id, label, proxyUrl ?? null],
  );
  return mapAccount(result.rows[0]!);
}

export async function listAccounts(): Promise<AccountRecord[]> {
  const result = await pool.query<AccountRecord>(
    `SELECT * FROM accounts ORDER BY created_at ASC`,
  );
  return result.rows.map(mapAccount);
}

export async function listAccountsWithTokens(): Promise<
  AccountWithTokenRecord[]
> {
  const result = await pool.query<AccountWithTokenRecord>(
    `
      SELECT
        a.*,
        (COALESCE(t.refresh_token, t.access_token) IS NOT NULL) AS has_token,
        t.expires_at AS token_expires_at
      FROM accounts a
      LEFT JOIN account_tokens t ON t.account_id = a.id
      ORDER BY a.created_at ASC
    `,
  );
  return result.rows.map((row) => ({
    ...mapAccount(row),
    has_token: Boolean(row.has_token),
    token_expires_at: row.token_expires_at
      ? new Date(row.token_expires_at)
      : null,
  }));
}

export async function findAccountById(
  id: string,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `SELECT * FROM accounts WHERE id = $1`,
    [id],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function findAccountByLabel(
  label: string,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `SELECT * FROM accounts WHERE label = $1`,
    [label],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function updateAccountProxy(
  accountId: string,
  proxyUrl?: string,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `
      UPDATE accounts
      SET proxy_url = $2,
          updated_at = now()
      WHERE id = $1
      RETURNING *
    `,
    [accountId, proxyUrl ?? null],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function deleteAccount(accountId: string): Promise<void> {
  await pool.query(`DELETE FROM accounts WHERE id = $1`, [accountId]);
}

export async function updateAccountMetadata(
  accountId: string,
  metadata: { projectId?: string | null; userTier?: string | null; email?: string | null },
): Promise<AccountRecord | null> {
  const assignments: string[] = [];
  const values: unknown[] = [accountId];
  let paramIndex = 2;

  if (Object.prototype.hasOwnProperty.call(metadata, 'projectId')) {
    assignments.push(`project_id = $${paramIndex}`);
    values.push(metadata.projectId ?? null);
    paramIndex += 1;
  }
  if (Object.prototype.hasOwnProperty.call(metadata, 'userTier')) {
    assignments.push(`user_tier = $${paramIndex}`);
    values.push(metadata.userTier ?? null);
    paramIndex += 1;
  }
  if (Object.prototype.hasOwnProperty.call(metadata, 'email')) {
    assignments.push(`user_email = $${paramIndex}`);
    values.push(metadata.email ?? null);
    paramIndex += 1;
  }

  if (assignments.length === 0) {
    return await findAccountById(accountId);
  }

  assignments.push('updated_at = now()');
  const result = await pool.query<AccountRecord>(
    `
      UPDATE accounts
      SET ${assignments.join(', ')}
      WHERE id = $1
      RETURNING *
    `,
    values,
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function updateDesiredProject(
  accountId: string,
  projectId: string | null,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `
      UPDATE accounts
      SET desired_project_id = $2,
          updated_at = now()
      WHERE id = $1
      RETURNING *
    `,
    [accountId, projectId],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function updatePreferredTier(
  accountId: string,
  tier: string | null,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `
      UPDATE accounts
      SET preferred_tier = $2,
          updated_at = now()
      WHERE id = $1
      RETURNING *
    `,
    [accountId, tier],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function setAccountEnabled(
  accountId: string,
  enabled: boolean,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `
      UPDATE accounts
      SET is_enabled = $2,
          updated_at = now()
      WHERE id = $1
      RETURNING *
    `,
    [accountId, enabled],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function clearAccountError(
  accountId: string,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `
      UPDATE accounts
      SET is_healthy = true,
          last_error_code = NULL,
          last_error_message = NULL,
          last_error_at = NULL,
          quota_metric = NULL,
          quota_limit = NULL,
          quota_resets_at = NULL,
          updated_at = now()
      WHERE id = $1
      RETURNING *
    `,
    [accountId],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function markAccountError(
  accountId: string,
  code: number,
  message: string,
  info?: {
    quotaMetric?: string | null;
    quotaLimit?: number | null;
    quotaResetAt?: Date | null;
  },
  options?: { disableAccount?: boolean },
): Promise<void> {
  const disableAccount = options?.disableAccount ?? true;
  await pool.query(
    `
      UPDATE accounts
      SET is_healthy = CASE WHEN $7 THEN false ELSE is_healthy END,
          last_error_code = $2,
          last_error_message = $3,
          last_error_at = now(),
          quota_metric = $4,
          quota_limit = $5,
          quota_resets_at = $6,
          updated_at = now()
      WHERE id = $1
    `,
    [
      accountId,
      code,
      message,
      info?.quotaMetric ?? null,
      info?.quotaLimit ?? null,
      info?.quotaResetAt ? info.quotaResetAt.toISOString() : null,
      disableAccount,
    ],
  );
}

export async function claimNextSchedulableAccount(
  leaseId: string,
  leaseExpiresAt: Date,
  maxConcurrentLeases: number,
  model?: string | null,
): Promise<AccountRecord | null> {
  await cleanupExpiredAccountLeases();
  const effectiveMax = Math.max(1, maxConcurrentLeases);
  const result = await pool.query<AccountRecord>(
    `
      WITH lease_counts AS (
        SELECT account_id, COUNT(*) AS active_leases
        FROM account_leases
        WHERE expires_at > now()
        GROUP BY account_id
      ),
      next_account AS (
        SELECT
          a.*, 
          COALESCE(lc.active_leases, 0) AS active_leases
        FROM accounts a
        JOIN account_tokens t ON t.account_id = a.id
        LEFT JOIN lease_counts lc ON lc.account_id = a.id
        WHERE a.is_enabled = true
          AND a.project_id IS NOT NULL
          AND (
            a.quota_resets_at IS NULL
            OR a.quota_resets_at <= now()
          )
          AND (
            a.is_healthy = true
            OR (
              a.is_healthy = false
              AND a.quota_resets_at IS NOT NULL
              AND a.quota_resets_at <= now()
            )
          )
          AND COALESCE(lc.active_leases, 0) < $3::bigint
          AND (
            $4::text IS NULL
            OR NOT EXISTS (
              SELECT 1
              FROM model_group_models mgm_filter
              WHERE mgm_filter.model = $4::text
            )
            OR EXISTS (
              SELECT 1
              FROM account_model_groups ag
              JOIN model_group_models mgm ON mgm.group_id = ag.group_id
              WHERE ag.account_id = a.id
                AND mgm.model = $4::text
            )
          )
        ORDER BY
          COALESCE(lc.active_leases, 0),
          COALESCE(a.last_used_at, '1970-01-01'::timestamptz),
          a.created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      ),
      inserted AS (
        INSERT INTO account_leases (lease_id, account_id, expires_at)
        SELECT $1, id, $2
        FROM next_account
        RETURNING account_id
      )
      UPDATE accounts a
      SET last_used_at = now(),
          lease_id = $1,
          lease_expires_at = $2,
          updated_at = now()
      FROM next_account na
      WHERE a.id = na.id
        AND EXISTS (SELECT 1 FROM inserted)
      RETURNING a.*
    `,
    [leaseId, leaseExpiresAt.toISOString(), effectiveMax, model ?? null],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

export async function releaseAccountLease(
  accountId: string,
  leaseId: string,
): Promise<boolean> {
  const result = await pool.query<{ id: string }>(
    `
      WITH deleted AS (
        DELETE FROM account_leases
        WHERE account_id = $1
          AND lease_id = $2
        RETURNING account_id
      ),
      next_active AS (
        SELECT lease_id, expires_at
        FROM account_leases
        WHERE account_id = $1
          AND expires_at > now()
        ORDER BY expires_at ASC
        LIMIT 1
      )
      UPDATE accounts a
      SET lease_id = next_active.lease_id,
          lease_expires_at = next_active.expires_at,
          updated_at = now()
      FROM deleted
      LEFT JOIN next_active ON true
      WHERE a.id = deleted.account_id
      RETURNING a.id
    `,
    [accountId, leaseId],
  );
  return Boolean(result.rowCount && result.rowCount > 0);
}

export async function updateAccountStatus(
  accountId: string,
  statusState: string | null,
  statusMessage: string | null,
): Promise<AccountRecord | null> {
  const result = await pool.query<AccountRecord>(
    `
      UPDATE accounts
      SET status_state = $2,
          status_message = $3,
          status_updated_at = now(),
          updated_at = now()
      WHERE id = $1
      RETURNING *
    `,
    [accountId, statusState, statusMessage],
  );
  return result.rows[0] ? mapAccount(result.rows[0]) : null;
}

function mapAccount(row: any): AccountRecord {
  return {
    id: row.id,
    label: row.label,
    proxy_url: row.proxy_url ?? null,
    project_id: row.project_id ?? null,
     lease_id: row.lease_id ?? null,
     lease_expires_at: row.lease_expires_at
      ? new Date(row.lease_expires_at)
      : null,
    desired_project_id: row.desired_project_id ?? null,
    preferred_tier: row.preferred_tier ?? null,
    user_email: row.user_email ?? null,
    user_tier: row.user_tier ?? null,
    is_enabled: row.is_enabled ?? true,
    is_healthy: row.is_healthy ?? true,
    last_error_code: row.last_error_code ?? null,
    last_error_message: row.last_error_message ?? null,
    last_error_at: row.last_error_at ? new Date(row.last_error_at) : null,
    last_used_at: row.last_used_at ? new Date(row.last_used_at) : null,
    quota_metric: row.quota_metric ?? null,
    quota_limit:
      typeof row.quota_limit === 'number'
        ? row.quota_limit
        : row.quota_limit
          ? Number(row.quota_limit)
          : null,
    quota_resets_at: row.quota_resets_at ? new Date(row.quota_resets_at) : null,
    status_state: row.status_state ?? null,
    status_message: row.status_message ?? null,
    status_updated_at: row.status_updated_at
      ? new Date(row.status_updated_at)
      : null,
    created_at: new Date(row.created_at),
    updated_at: new Date(row.updated_at),
  };
}
