import {
  fetchAggregatedRequestStats,
  insertRequestLog,
} from '../db/requestLogRepository.js';
import { logger } from '../logger.js';

export interface RequestLogRecord {
  accountId: string;
  model: string;
  method: string;
  isSuccess: boolean;
  statusCode?: number | null;
}

export interface RequestStatsSummary {
  accountId: string;
  accountLabel: string;
  accountEmail: string | null;
  model: string;
  totalCount: number;
  lastDayCount: number;
  lastHourCount: number;
  successCount: number;
  successRate: number;
  lastRequestAt: Date | null;
}

export class RequestStatsService {
  private writeQueue: Promise<void> = Promise.resolve();

  recordRequest(params: RequestLogRecord): void {
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        try {
          await insertRequestLog(params);
        } catch (error) {
          logger.warn(
            { err: error, accountId: params.accountId, model: params.model },
            'Failed to record request log',
          );
        }
      });
  }

  async listRequestStats(): Promise<RequestStatsSummary[]> {
    const rows = await fetchAggregatedRequestStats();
    return rows.map((row) => ({
      accountId: row.account_id,
      accountLabel: row.account_label,
      accountEmail: row.account_email,
      model: row.model,
      totalCount: row.total_count,
      lastDayCount: row.last_day_count,
      lastHourCount: row.last_hour_count,
      successCount: row.success_count,
      successRate:
        row.total_count > 0 ? row.success_count / row.total_count : 0,
      lastRequestAt: row.last_request_at,
    }));
  }
}
