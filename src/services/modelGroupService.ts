import { randomUUID } from 'node:crypto';
import {
  deleteModelGroupRecord,
  findModelGroupById,
  insertModelGroup,
  listModelGroupsWithModels,
  updateModelGroupRecord,
  type ModelGroupWithModelsRecord,
} from '../db/modelGroupRepository.js';
import { HttpError } from '../utils/errors.js';
import { SUPPORTED_MODEL_SET } from '../constants/models.js';

export interface ModelGroupSummary {
  id: string;
  name: string;
  description: string | null;
  models: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateModelGroupInput {
  name: string;
  description?: string | null;
  models: string[];
}

export interface UpdateModelGroupInput {
  name?: string;
  description?: string | null;
  models?: string[];
}

export class ModelGroupService {
  async listGroups(): Promise<ModelGroupSummary[]> {
    const rows = await listModelGroupsWithModels();
    return rows.map(mapModelGroup);
  }

  async createGroup(input: CreateModelGroupInput): Promise<ModelGroupSummary> {
    const name = normalizeGroupName(input.name);
    const description =
      typeof input.description === 'string' && input.description.trim()
        ? input.description.trim()
        : null;
    const models = normalizeModelList(input.models);
    if (!models.length) {
      throw new HttpError('至少需要一个模型 ID', 400);
    }
    try {
      const record = await insertModelGroup(
        randomUUID(),
        name,
        description,
        models,
      );
      return mapModelGroup(record);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new HttpError('模型分组名称已存在', 409);
      }
      throw error;
    }
  }

  async updateGroup(
    id: string,
    input: UpdateModelGroupInput,
  ): Promise<ModelGroupSummary> {
    const updates: UpdateModelGroupInput = {};
    let legacyModels: ReadonlySet<string> | undefined;
    if (Object.prototype.hasOwnProperty.call(input, 'name')) {
      updates.name = normalizeGroupName(input.name ?? '');
    }
    if (Object.prototype.hasOwnProperty.call(input, 'description')) {
      const description =
        typeof input.description === 'string' &&
        input.description.trim().length > 0
          ? input.description.trim()
          : null;
      updates.description = description;
    }
    if (Object.prototype.hasOwnProperty.call(input, 'models')) {
      if (!legacyModels) {
        const existing = await findModelGroupById(id);
        if (!existing) {
          throw new HttpError('未知的模型', 404);
        }
        legacyModels = buildLegacyModelLookup(existing.models);
      }
      updates.models = normalizeModelList(input.models ?? [], {
        allowedLegacy: legacyModels,
      });
    }
    try {
      const record = await updateModelGroupRecord(id, updates);
      if (!record) {
        throw new HttpError('模型分组不存在', 404);
      }
      return mapModelGroup(record);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new HttpError('模型分组名称已存在', 409);
      }
      throw error;
    }
  }

  async deleteGroup(id: string): Promise<void> {
    const deleted = await deleteModelGroupRecord(id);
    if (!deleted) {
      throw new HttpError('模型分组不存在', 404);
    }
  }
}

function mapModelGroup(record: ModelGroupWithModelsRecord): ModelGroupSummary {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    models: record.models ?? [],
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function normalizeGroupName(name: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) {
    throw new HttpError('分组名称不能为空', 400);
  }
  return trimmed;
}

function normalizeModelList(
  models: string[],
  options?: { allowedLegacy?: ReadonlySet<string> },
): string[] {
  if (!Array.isArray(models)) return [];
  const allowedLegacy = options?.allowedLegacy;
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of models) {
    if (typeof entry !== 'string') continue;
    let model = entry.trim();
    if (model.startsWith('models/')) {
      model = model.slice('models/'.length);
    }
    if (!model) continue;
    const key = model.toLowerCase();
    if (
      !SUPPORTED_MODEL_SET.has(model) &&
      !(allowedLegacy && allowedLegacy.has(key))
    ) {
      throw new HttpError(`模型 ${model} 不受支持`, 400);
    }
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(model);
  }
  return normalized;
}

function buildLegacyModelLookup(models: string[] | null): Set<string> {
  const lookup = new Set<string>();
  if (!Array.isArray(models)) {
    return lookup;
  }
  for (const entry of models) {
    if (typeof entry !== 'string') continue;
    let model = entry.trim();
    if (model.startsWith('models/')) {
      model = model.slice('models/'.length);
    }
    if (!model) continue;
    lookup.add(model.toLowerCase());
  }
  return lookup;
}
