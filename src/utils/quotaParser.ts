interface StructuredError {
  code?: number;
  message?: string;
  details?: Array<Record<string, any>>;
}

export interface QuotaInfo {
  metric?: string | null;
  limit?: number | null;
  resetAt?: Date | null;
}

export function parseQuotaInfo(input: unknown): QuotaInfo | null {
  const error = extractErrorObject(input);
  if (!error || !Array.isArray(error.details)) {
    return null;
  }

  const info: QuotaInfo = {};

  for (const detail of error.details) {
    if (!detail || typeof detail !== 'object') continue;
    const typed = detail as { [key: string]: any };
    const type = typed['@type'];

    if (typeof type !== 'string') continue;

    if (type.includes('RetryInfo')) {
      const delaySeconds = parseDurationInSeconds(typed.retryDelay);
      if (delaySeconds && delaySeconds > 0) {
        info.resetAt = new Date(Date.now() + delaySeconds * 1000);
      }
    } else if (type.includes('QuotaFailure')) {
      const violations = Array.isArray(typed.violations)
        ? typed.violations
        : [];
      if (violations.length > 0) {
        const violation = violations[0];
        if (!info.metric) {
          info.metric =
            violation.quotaMetric ??
            violation.quotaId ??
            violation.description ??
            null;
        }
        if (info.limit == null && violation.quotaValue != null) {
          const limitNumber = Number(violation.quotaValue);
          if (!Number.isNaN(limitNumber)) {
            info.limit = limitNumber;
          }
        }
      }
    } else if (
      type.includes('ErrorInfo') &&
      typeof typed.metadata === 'object' &&
      typed.metadata !== null
    ) {
      // Some responses include quota hint metadata, e.g. `quota_limit`.
      if (!info.metric && typeof typed.metadata['quota_limit'] === 'string') {
        info.metric = typed.metadata['quota_limit'];
      }
    }
  }

  if (
    info.metric != null ||
    info.limit != null ||
    info.resetAt != null
  ) {
    return info;
  }
  return null;
}

function extractErrorObject(input: unknown): StructuredError | null {
  let payload: unknown = input;
  if (payload == null) return null;

  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }

  if (typeof payload === 'object' && payload !== null) {
    const topLevel = payload as Record<string, unknown>;
    if ('error' in topLevel && typeof topLevel.error === 'object') {
      payload = topLevel.error as StructuredError;
    }
  }

  if (typeof payload === 'object' && payload !== null) {
    return payload as StructuredError;
  }
  return null;
}

function parseDurationInSeconds(duration?: string): number | null {
  if (!duration) return null;
  const value = duration.trim();
  if (value.endsWith('ms')) {
    const ms = Number(value.slice(0, -2));
    return Number.isFinite(ms) ? ms / 1000 : null;
  }
  if (value.endsWith('s')) {
    const seconds = Number(value.slice(0, -1));
    return Number.isFinite(seconds) ? seconds : null;
  }
  return null;
}
