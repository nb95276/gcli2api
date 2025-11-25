import { Pool } from 'pg';
import { config } from '../config.js';
import { logger } from '../logger.js';

export const pool = new Pool({
  connectionString: config.databaseUrl,
});

pool.on('error', (error: Error) => {
  logger.error({ err: error }, 'Unexpected PostgreSQL client error');
});

export async function initDb() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS accounts (
        id UUID PRIMARY KEY,
        label TEXT NOT NULL UNIQUE,
        proxy_url TEXT,
        project_id TEXT,
        lease_id UUID,
        lease_expires_at TIMESTAMPTZ,
        desired_project_id TEXT,
        preferred_tier TEXT,
        user_email TEXT,
        user_tier TEXT,
        is_enabled BOOLEAN NOT NULL DEFAULT true,
        is_healthy BOOLEAN NOT NULL DEFAULT true,
        last_error_code INTEGER,
        last_error_message TEXT,
        last_error_at TIMESTAMPTZ,
        quota_metric TEXT,
        quota_limit BIGINT,
        quota_resets_at TIMESTAMPTZ,
        status_state TEXT,
        status_message TEXT,
        status_updated_at TIMESTAMPTZ,
        last_used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS account_tokens (
        account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        access_token TEXT,
        refresh_token TEXT NOT NULL,
        scope TEXT,
        token_type TEXT,
        expires_at TIMESTAMPTZ,
        raw_tokens JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS account_leases (
        lease_id UUID PRIMARY KEY,
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        id UUID PRIMARY KEY,
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        state TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL,
        UNIQUE(account_id, state)
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS request_logs (
        id BIGSERIAL PRIMARY KEY,
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        method TEXT NOT NULL,
        status_code INTEGER,
        is_success BOOLEAN NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS model_groups (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS model_group_models (
        group_id UUID NOT NULL REFERENCES model_groups(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (group_id, model)
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS account_model_groups (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        group_id UUID NOT NULL REFERENCES model_groups(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (account_id, group_id)
      );
    `);
    await client.query(`
      ALTER TABLE accounts
        ADD COLUMN IF NOT EXISTS project_id TEXT,
        ADD COLUMN IF NOT EXISTS lease_id UUID,
        ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS desired_project_id TEXT,
        ADD COLUMN IF NOT EXISTS preferred_tier TEXT,
        ADD COLUMN IF NOT EXISTS is_enabled BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS is_healthy BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS last_error_code INTEGER,
        ADD COLUMN IF NOT EXISTS last_error_message TEXT,
        ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS quota_metric TEXT,
        ADD COLUMN IF NOT EXISTS quota_limit BIGINT,
        ADD COLUMN IF NOT EXISTS quota_resets_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS status_state TEXT,
        ADD COLUMN IF NOT EXISTS status_message TEXT,
        ADD COLUMN IF NOT EXISTS status_updated_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS accounts_last_used_idx
        ON accounts (COALESCE(last_used_at, '1970-01-01'::timestamptz));
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS accounts_lease_expires_idx
        ON accounts (lease_expires_at);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS account_leases_account_idx
        ON account_leases (account_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS account_leases_expires_idx
        ON account_leases (expires_at);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS request_logs_account_model_idx
        ON request_logs (account_id, model, created_at DESC);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS request_logs_created_idx
        ON request_logs (created_at DESC);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS model_group_models_model_idx
        ON model_group_models (model);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS account_model_groups_group_idx
        ON account_model_groups (group_id);
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
