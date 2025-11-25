import dotenv from 'dotenv';

dotenv.config();

const numberFromEnv = (value: string | undefined, fallback: number): number =>
  value ? Number(value) || fallback : fallback;

export const config = {
  port: numberFromEnv(process.env.PORT, 3070),
  databaseUrl: process.env.DATABASE_URL ?? '',
  sessionTtlMinutes: numberFromEnv(process.env.SESSION_TTL_MINUTES, 15),
  logLevel: process.env.LOG_LEVEL ?? 'info',
  accountLeaseDurationSeconds: numberFromEnv(
    process.env.ACCOUNT_LEASE_DURATION_SECONDS,
    120,
  ),
  accountMaxConcurrentLeases: Math.max(
    1,
    numberFromEnv(process.env.ACCOUNT_MAX_CONCURRENT_LEASES, 4),
  ),
  accountAcquireMaxAttempts: Math.max(
    1,
    numberFromEnv(process.env.ACCOUNT_ACQUIRE_MAX_ATTEMPTS, 5),
  ),
  accountAcquireRetryDelayMs: Math.max(
    0,
    numberFromEnv(process.env.ACCOUNT_ACQUIRE_RETRY_DELAY_MS, 50),
  ),
  quotaCooldownWithoutResetSeconds: numberFromEnv(
    process.env.QUOTA_COOLDOWN_WITHOUT_RESET_SECONDS,
    60,
  ),
};

if (!config.databaseUrl) {
  throw new Error('DATABASE_URL must be configured');
}

export type AppConfig = typeof config;
