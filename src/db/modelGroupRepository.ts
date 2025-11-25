import { pool } from './pool.js';

export interface ModelGroupRecord {
  id: string;
  name: string;
  description: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ModelGroupWithModelsRecord extends ModelGroupRecord {
  models: string[];
}

export interface AccountModelGroupRow {
  account_id: string;
  group_id: string;
  group_name: string;
  group_description: string | null;
  models: string[];
}

export async function listModelGroupsWithModels(): Promise<
  ModelGroupWithModelsRecord[]
> {
  const result = await pool.query<{
    id: string;
    name: string;
    description: string | null;
    created_at: Date;
    updated_at: Date;
    models: string[];
  }>(`
    SELECT
      mg.id,
      mg.name,
      mg.description,
      mg.created_at,
      mg.updated_at,
      COALESCE(
        json_agg(mgm.model ORDER BY mgm.model)
          FILTER (WHERE mgm.model IS NOT NULL),
        '[]'
      ) AS models
    FROM model_groups mg
    LEFT JOIN model_group_models mgm ON mgm.group_id = mg.id
    GROUP BY mg.id
    ORDER BY mg.created_at ASC;
  `);
  return result.rows.map(mapModelGroupWithModels);
}

export async function findModelGroupById(
  id: string,
): Promise<ModelGroupWithModelsRecord | null> {
  const result = await pool.query<{
    id: string;
    name: string;
    description: string | null;
    created_at: Date;
    updated_at: Date;
    models: string[];
  }>(
    `
      SELECT
        mg.id,
        mg.name,
        mg.description,
        mg.created_at,
        mg.updated_at,
        COALESCE(
          json_agg(mgm.model ORDER BY mgm.model)
            FILTER (WHERE mgm.model IS NOT NULL),
          '[]'
        ) AS models
      FROM model_groups mg
      LEFT JOIN model_group_models mgm ON mgm.group_id = mg.id
      WHERE mg.id = $1
      GROUP BY mg.id
    `,
    [id],
  );
  if (!result.rows[0]) {
    return null;
  }
  return mapModelGroupWithModels(result.rows[0]);
}

export async function insertModelGroup(
  id: string,
  name: string,
  description: string | null,
  models: string[],
): Promise<ModelGroupWithModelsRecord> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `
        INSERT INTO model_groups (id, name, description)
        VALUES ($1, $2, $3)
      `,
      [id, name, description ?? null],
    );
    if (models.length) {
      const placeholders = models
        .map((_, index) => `($1, $${index + 2})`)
        .join(',');
      await client.query(
        `INSERT INTO model_group_models (group_id, model) VALUES ${placeholders}`,
        [id, ...models],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const group = await findModelGroupById(id);
  if (!group) {
    throw new Error('Failed to load inserted model group');
  }
  return group;
}

export async function updateModelGroupRecord(
  id: string,
  updates: {
    name?: string;
    description?: string | null;
    models?: string[];
  },
): Promise<ModelGroupWithModelsRecord | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM model_groups WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!existing.rowCount) {
      await client.query('ROLLBACK');
      return null;
    }
    if (
      Object.prototype.hasOwnProperty.call(updates, 'name') ||
      Object.prototype.hasOwnProperty.call(updates, 'description')
    ) {
      const setClauses: string[] = [];
      const params: unknown[] = [id];
      let paramIndex = 2;
      if (Object.prototype.hasOwnProperty.call(updates, 'name')) {
        setClauses.push(`name = $${paramIndex}`);
        params.push(updates.name ?? null);
        paramIndex += 1;
      }
      if (Object.prototype.hasOwnProperty.call(updates, 'description')) {
        setClauses.push(`description = $${paramIndex}`);
        params.push(updates.description ?? null);
        paramIndex += 1;
      }
      if (setClauses.length) {
        setClauses.push(`updated_at = now()`);
        await client.query(
          `
            UPDATE model_groups
            SET ${setClauses.join(', ')}
            WHERE id = $1
          `,
          params,
        );
      }
    } else {
      await client.query(
        `UPDATE model_groups SET updated_at = now() WHERE id = $1`,
        [id],
      );
    }

    if (Object.prototype.hasOwnProperty.call(updates, 'models')) {
      await client.query(
        `DELETE FROM model_group_models WHERE group_id = $1`,
        [id],
      );
      const models = updates.models ?? [];
      if (models.length) {
        const placeholders = models
          .map((_, index) => `($1, $${index + 2})`)
          .join(',');
        await client.query(
          `INSERT INTO model_group_models (group_id, model) VALUES ${placeholders}`,
          [id, ...models],
        );
      }
      await client.query(
        `UPDATE model_groups SET updated_at = now() WHERE id = $1`,
        [id],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return await findModelGroupById(id);
}

export async function deleteModelGroupRecord(id: string): Promise<boolean> {
  const result = await pool.query(
    `DELETE FROM model_groups WHERE id = $1`,
    [id],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function setAccountModelGroups(
  accountId: string,
  groupIds: string[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM account_model_groups WHERE account_id = $1`,
      [accountId],
    );
    if (groupIds.length) {
      const placeholders = groupIds
        .map((_, index) => `($1, $${index + 2})`)
        .join(',');
      await client.query(
        `INSERT INTO account_model_groups (account_id, group_id) VALUES ${placeholders}`,
        [accountId, ...groupIds],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function listAccountModelGroupAssignments(): Promise<
  AccountModelGroupRow[]
> {
  const result = await pool.query<{
    account_id: string;
    group_id: string;
    group_name: string;
    group_description: string | null;
    models: string[];
  }>(`
    SELECT
      ag.account_id,
      mg.id AS group_id,
      mg.name AS group_name,
      mg.description AS group_description,
      COALESCE(
        json_agg(mgm.model ORDER BY mgm.model)
          FILTER (WHERE mgm.model IS NOT NULL),
        '[]'
      ) AS models
    FROM account_model_groups ag
    JOIN model_groups mg ON mg.id = ag.group_id
    LEFT JOIN model_group_models mgm ON mgm.group_id = mg.id
    GROUP BY ag.account_id, mg.id, mg.name, mg.description
    ORDER BY mg.name ASC;
  `);
  return result.rows.map((row) => ({
    account_id: row.account_id,
    group_id: row.group_id,
    group_name: row.group_name,
    group_description: row.group_description,
    models: Array.isArray(row.models) ? row.models : [],
  }));
}

export async function findModelGroupsByIds(
  ids: string[],
): Promise<ModelGroupRecord[]> {
  if (!ids.length) return [];
  const result = await pool.query<ModelGroupRecord>(
    `
      SELECT id, name, description, created_at, updated_at
      FROM model_groups
      WHERE id = ANY($1::uuid[])
    `,
    [ids],
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

function mapModelGroupWithModels(
  row: {
    id: string;
    name: string;
    description: string | null;
    created_at: Date;
    updated_at: Date;
    models: string[];
  },
): ModelGroupWithModelsRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    models: Array.isArray(row.models) ? row.models : [],
  };
}
