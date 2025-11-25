import { pool } from './pool.js';

export interface RequestLogInput {
  accountId: string;
  model: string;
  method: string;
  isSuccess: boolean;
  statusCode?: number | null;
}

export interface RequestStatsRow {
  account_id: string;
  account_label: string;
  account_email: string | null;
  model: string;
  total_count: number;
  last_day_count: number;
  last_hour_count: number;
  success_count: number;
  last_request_at: Date | null;
}

export async function insertRequestLog(params: RequestLogInput): Promise<void> {
  await pool.query(
    `
      INSERT INTO request_logs (account_id, model, method, status_code, is_success)
      VALUES ($1, $2, $3, $4, $5)
    `,
    [
      params.accountId,
      params.model,
      params.method,
      typeof params.statusCode === 'number' ? params.statusCode : null,
      params.isSuccess,
    ],
  );
}

export async function fetchAggregatedRequestStats(): Promise<RequestStatsRow[]> {
  const result = await pool.query<{
    account_id: string;
    account_label: string;
    account_email: string | null;
    model: string;
    total_count: string | number;
    last_day_count: string | number | null;
    last_hour_count: string | number | null;
    success_count: string | number;
    last_request_at: Date | null;
  }>(`
    SELECT
      rl.account_id,
      acc.label AS account_label,
      acc.user_email AS account_email,
      rl.model,
      COUNT(*) AS total_count,
      COUNT(*) FILTER (WHERE rl.created_at >= now() - interval '1 day') AS last_day_count,
      COUNT(*) FILTER (WHERE rl.created_at >= now() - interval '1 hour') AS last_hour_count,
      COUNT(*) FILTER (WHERE rl.is_success) AS success_count,
      MAX(rl.created_at) AS last_request_at
    FROM request_logs rl
    JOIN accounts acc ON acc.id = rl.account_id
    GROUP BY rl.account_id, acc.label, acc.user_email, rl.model
    ORDER BY acc.label ASC, rl.model ASC;
  `);
  return result.rows.map((row) => ({
    account_id: row.account_id,
    account_label: row.account_label,
    account_email: row.account_email ?? null,
    model: row.model,
    total_count: Number(row.total_count ?? 0),
    last_day_count: Number(row.last_day_count ?? 0),
    last_hour_count: Number(row.last_hour_count ?? 0),
    success_count: Number(row.success_count ?? 0),
    last_request_at: row.last_request_at ? new Date(row.last_request_at) : null,
  }));
}
