import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AccountRecord,
  AccountWithTokenRecord,
  clearAccountError,
  createAccount,
  deleteAccount,
  findAccountById,
  findAccountByLabel,
  listAccountsWithTokens,
  markAccountError,
  claimNextSchedulableAccount,
  releaseAccountLease as releaseAccountLeaseRepo,
  setAccountEnabled,
  updateAccountMetadata,
  updateAccountProxy,
  updatePreferredTier,
  updateDesiredProject as updateDesiredProjectRepo,
  updateAccountStatus,
} from '../db/accountRepository.js';
import { getTokens } from '../db/tokenRepository.js';
import { HttpError } from '../utils/errors.js';
import type { QuotaInfo } from '../utils/quotaParser.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import {
  findModelGroupsByIds,
  listAccountModelGroupAssignments,
  setAccountModelGroups,
} from '../db/modelGroupRepository.js';

export interface AccountSummary {
  id: string;
  label: string;
  proxyUrl: string | null;
  projectId: string | null;
  leaseId: string | null;
  leaseExpiresAt: Date | null;
  desiredProjectId: string | null;
  tierPreference: string | null;
  userTier: string | null;
  userEmail: string | null;
  hasToken: boolean;
  tokenExpiresAt: Date | null;
  isEnabled: boolean;
  isHealthy: boolean;
  lastErrorCode: number | null;
  lastErrorMessage: string | null;
  lastErrorAt: Date | null;
  lastUsedAt: Date | null;
  quotaMetric: string | null;
  quotaLimit: number | null;
  quotaResetsAt: Date | null;
  statusState: string | null;
  statusMessage: string | null;
  statusUpdatedAt: Date | null;
  createdAt: Date;
  modelGroups: AccountModelGroupSummary[];
}

export interface AccountLease {
  account: AccountRecord;
  leaseId: string;
  leaseExpiresAt: Date;
}

export class AccountService {
  async listAccounts(): Promise<AccountSummary[]> {
    const [rows, groupRows] = await Promise.all([
      listAccountsWithTokens(),
      listAccountModelGroupAssignments(),
    ]);
    const groupMap = new Map<string, AccountModelGroupSummary[]>();
    for (const row of groupRows) {
      const summary: AccountModelGroupSummary = {
        id: row.group_id,
        name: row.group_name,
        description: row.group_description,
        models: row.models ?? [],
      };
      if (!groupMap.has(row.account_id)) {
        groupMap.set(row.account_id, []);
      }
      groupMap.get(row.account_id)!.push(summary);
    }
    for (const groups of groupMap.values()) {
      groups.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    }
    return rows.map((row) => mapSummary(row, groupMap.get(row.id) ?? []));
  }

  async createAccount(label: string, proxyUrl?: string): Promise<AccountSummary> {
    const normalized = label.trim();
    if (!normalized) {
      throw new HttpError('Label is required', 400);
    }
    const existing = await findAccountByLabel(normalized);
    if (existing) {
      throw new HttpError('Label already exists', 409);
    }
    const record = await createAccount(randomUUID(), normalized, proxyUrl);
    return mapSummary({
      ...record,
      has_token: false,
      token_expires_at: null,
    } as AccountWithTokenRecord & { token_expires_at: null; has_token: boolean });
  }

  async deleteAccount(accountId: string): Promise<void> {
    const account = await findAccountById(accountId);
    if (!account) {
      throw new HttpError('Account not found', 404);
    }
    await deleteAccount(accountId);
  }

  async updateProxy(accountId: string, proxyUrl?: string): Promise<AccountSummary> {
    const updated = await updateAccountProxy(accountId, proxyUrl);
    if (!updated) {
      throw new HttpError('Account not found', 404);
    }
    const tokens = await getTokens(accountId);
    return mapSummary({
      ...updated,
      has_token: Boolean(tokens),
      token_expires_at: tokens?.expires_at ?? null,
    } as AccountWithTokenRecord & { token_expires_at: Date | null; has_token: boolean });
  }

  async resolveAccount(identifier: string): Promise<AccountRecord> {
    const byId = await findAccountById(identifier);
    if (byId) return byId;
    const byLabel = await findAccountByLabel(identifier);
    if (byLabel) return byLabel;
    throw new HttpError('Account not found', 404);
  }

  async touchMetadata(
    accountId: string,
    metadata: { projectId?: string | null; userTier?: string | null; email?: string | null },
  ): Promise<AccountRecord | null> {
    return await updateAccountMetadata(accountId, metadata);
  }

  async setEnabled(accountId: string, enabled: boolean): Promise<AccountSummary> {
    const updated = await setAccountEnabled(accountId, enabled);
    if (!updated) {
      throw new HttpError('Account not found', 404);
    }
    const tokens = await getTokens(accountId);
    return mapSummary({
      ...updated,
      has_token: Boolean(tokens),
      token_expires_at: tokens?.expires_at ?? null,
    } as AccountWithTokenRecord & { token_expires_at: Date | null; has_token: boolean });
  }

  async resetHealth(accountId: string): Promise<AccountSummary> {
    const updated = await clearAccountError(accountId);
    if (!updated) {
      throw new HttpError('Account not found', 404);
    }
    const tokens = await getTokens(accountId);
    return mapSummary({
      ...updated,
      has_token: Boolean(tokens),
      token_expires_at: tokens?.expires_at ?? null,
    } as AccountWithTokenRecord & { token_expires_at: Date | null; has_token: boolean });
  }

  async getAccountForRequest(model?: string): Promise<AccountLease> {
    const leaseId = randomUUID();
    const leaseExpiresAt = new Date(
      Date.now() + config.accountLeaseDurationSeconds * 1000,
    );
    const maxAttempts = Math.max(1, config.accountAcquireMaxAttempts);
    const retryDelayMs = Math.max(0, config.accountAcquireRetryDelayMs);
    let attempt = 0;
    let next: AccountRecord | null = null;
    while (attempt < maxAttempts) {
      next = await claimNextSchedulableAccount(
        leaseId,
        leaseExpiresAt,
        config.accountMaxConcurrentLeases,
        model,
      );
      if (next) {
        break;
      }
      attempt += 1;
      if (attempt < maxAttempts && retryDelayMs > 0) {
        await delay(retryDelayMs);
      }
    }
    if (!next) {
      throw new HttpError('没有可用的账号，请检查授权状态或重新启用。', 503);
    }
    if (!next.is_healthy && next.quota_resets_at) {
      const refreshed = await clearAccountError(next.id);
      if (refreshed) {
        next = refreshed;
      }
    }
    const normalizedAccount: AccountRecord = {
      ...next,
      lease_id: next.lease_id ?? leaseId,
      lease_expires_at: next.lease_expires_at ?? leaseExpiresAt,
    };
    return {
      account: normalizedAccount,
      leaseId,
      leaseExpiresAt: normalizedAccount.lease_expires_at ?? leaseExpiresAt,
    };
  }

  async reportError(
    accountId: string,
    code: number,
    message: string,
    options?: { disableAccount?: boolean },
  ) {
    await markAccountError(
      accountId,
      code,
      message,
      {
        quotaMetric: null,
        quotaLimit: null,
        quotaResetAt: null,
      },
      options,
    );
  }

  async reportQuotaError(
    accountId: string,
    code: number,
    message: string,
    info?: QuotaInfo,
    options?: { disableAccount?: boolean },
  ) {
    await markAccountError(
      accountId,
      code,
      message,
      {
        quotaMetric: info?.metric ?? null,
        quotaLimit: info?.limit ?? null,
        quotaResetAt: info?.resetAt ?? null,
      },
      options,
    );
  }

  async reportHealthy(accountId: string) {
    await clearAccountError(accountId);
  }

  async updateDesiredProject(accountId: string, projectId: string | null) {
    const updated = await updateDesiredProjectRepo(accountId, projectId);
    if (!updated) {
      throw new HttpError('Account not found', 404);
    }
    const tokens = await getTokens(accountId);
    return mapSummary({
      ...updated,
      has_token: Boolean(tokens),
      token_expires_at: tokens?.expires_at ?? null,
    } as AccountWithTokenRecord & { token_expires_at: Date | null; has_token: boolean });
  }

  async updateTierPreference(accountId: string, tier: string | null) {
    const updated = await updatePreferredTier(accountId, tier);
    if (!updated) {
      throw new HttpError('Account not found', 404);
    }
    const tokens = await getTokens(accountId);
    return mapSummary({
      ...updated,
      has_token: Boolean(tokens),
      token_expires_at: tokens?.expires_at ?? null,
    } as AccountWithTokenRecord & { token_expires_at: Date | null; has_token: boolean });
  }

  async setStatus(accountId: string, state: string | null, message?: string | null) {
    await updateAccountStatus(accountId, state, message ?? null);
  }

  async assignModelGroups(accountId: string, groupIds: string[]): Promise<void> {
    const account = await findAccountById(accountId);
    if (!account) {
      throw new HttpError('Account not found', 404);
    }
    const uniqueGroupIds = Array.from(new Set(groupIds));
    if (uniqueGroupIds.length) {
      const groups = await findModelGroupsByIds(uniqueGroupIds);
      const existingIds = new Set(groups.map((group) => group.id));
      const missing = uniqueGroupIds.filter((id) => !existingIds.has(id));
      if (missing.length) {
        throw new HttpError('模型分组不存在', 404);
      }
    }
    await setAccountModelGroups(accountId, uniqueGroupIds);
  }

  async releaseAccountLease(accountId: string, leaseId: string): Promise<void> {
    try {
      const released = await releaseAccountLeaseRepo(accountId, leaseId);
      if (!released) {
        logger.warn(
          { accountId, leaseId },
          'Account lease already cleared or expired',
        );
      }
    } catch (error) {
      logger.error(
        { accountId, leaseId, err: error },
        'Failed to release account lease',
      );
    }
  }
}

function mapSummary(
  record: AccountWithTokenRecord,
  modelGroups: AccountModelGroupSummary[] = [],
): AccountSummary {
  return {
    id: record.id,
    label: record.label,
    proxyUrl: record.proxy_url,
    projectId: record.project_id,
    leaseId: record.lease_id,
    leaseExpiresAt: record.lease_expires_at,
    desiredProjectId: record.desired_project_id,
    tierPreference: record.preferred_tier,
    userTier: record.user_tier,
    userEmail: record.user_email,
    hasToken: record.has_token,
    tokenExpiresAt: record.token_expires_at,
    isEnabled: record.is_enabled,
    isHealthy: record.is_healthy,
    lastErrorCode: record.last_error_code,
    lastErrorMessage: record.last_error_message,
    lastErrorAt: record.last_error_at,
    lastUsedAt: record.last_used_at,
    quotaMetric: record.quota_metric,
    quotaLimit: record.quota_limit ?? null,
    quotaResetsAt: record.quota_resets_at,
    statusState: record.status_state ?? null,
    statusMessage: record.status_message ?? null,
    statusUpdatedAt: record.status_updated_at ?? null,
    createdAt: record.created_at,
    modelGroups,
  };
}

export interface AccountModelGroupSummary {
  id: string;
  name: string;
  description: string | null;
  models: string[];
}
