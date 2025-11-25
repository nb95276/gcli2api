import type {
  ContentListUnion,
  CountTokensParameters,
  GenerateContentConfig,
  GenerateContentParameters,
} from '@google/genai';
import { HttpError } from './errors.js';
import { SUPPORTED_MODEL_SET } from '../constants/models.js';

type UnknownRecord = Record<string, unknown>;

const DIRECT_CONFIG_FIELDS = [
  'systemInstruction',
  'cachedContent',
  'tools',
  'toolConfig',
  'labels',
  'safetySettings',
  'responseModalities',
  'mediaResolution',
  'speechConfig',
  'audioTimestamp',
  'automaticFunctionCalling',
  'thinkingConfig',
  'imageConfig',
] as const satisfies readonly (keyof GenerateContentConfig)[];

const GENERATION_CONFIG_FIELDS = [
  'temperature',
  'topP',
  'topK',
  'candidateCount',
  'maxOutputTokens',
  'stopSequences',
  'responseLogprobs',
  'logprobs',
  'presencePenalty',
  'frequencyPenalty',
  'seed',
  'responseMimeType',
  'responseSchema',
  'responseJsonSchema',
  'routingConfig',
  'modelSelectionConfig',
  'responseModalities',
  'mediaResolution',
  'speechConfig',
  'audioTimestamp',
  'automaticFunctionCalling',
  'thinkingConfig',
  'imageConfig',
] as const satisfies readonly (keyof GenerateContentConfig)[];

const MODELS_PREFIX = 'models/';
interface RawGenerateContentRequest extends UnknownRecord {
  model?: string;
  contents?: ContentListUnion;
  config?: GenerateContentConfig;
  generationConfig?: Partial<GenerateContentConfig>;
}

function assertObject(value: unknown): asserts value is UnknownRecord {
  if (!value || typeof value !== 'object') {
    throw new HttpError('Request body must be a JSON object', 400);
  }
}

function ensureModelPresent<T extends RawGenerateContentRequest>(
  payload: T,
): asserts payload is T & { model: string } {
  if (!payload.model || typeof payload.model !== 'string') {
    throw new HttpError('model is required', 400);
  }
}

function ensureContentsPresent<T extends RawGenerateContentRequest>(
  payload: T,
): asserts payload is T & { contents: ContentListUnion } {
  if (
    payload.contents === undefined ||
    payload.contents === null
  ) {
    throw new HttpError('contents is required', 400);
  }
}

function mergeConfigs(
  payload: RawGenerateContentRequest & { model: string },
): GenerateContentConfig | undefined {
  const merged: GenerateContentConfig = payload.config
    ? { ...payload.config }
    : {};

  for (const key of DIRECT_CONFIG_FIELDS) {
    if (payload[key] !== undefined) {
      (merged as UnknownRecord)[key] = payload[key];
    }
  }

  const generation = payload.generationConfig;
  if (generation && typeof generation === 'object') {
    for (const key of GENERATION_CONFIG_FIELDS) {
      if ((generation as UnknownRecord)[key] !== undefined) {
        (merged as UnknownRecord)[key] = (generation as UnknownRecord)[key];
      }
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function normalizeGenerateContentRequest(
  rawPayload: unknown,
): GenerateContentParameters {
  assertObject(rawPayload);
  const payload = rawPayload as RawGenerateContentRequest;
  ensureModelPresent(payload);
  ensureContentsPresent(payload);

  const config = mergeConfigs(payload);
  const normalized: GenerateContentParameters = {
    model: normalizeModelAlias(payload.model),
    contents: payload.contents,
  };
  if (config) {
    normalized.config = config;
  }
  return normalized;
}

export function normalizeCountTokensRequest(
  rawPayload: unknown,
): CountTokensParameters {
  assertObject(rawPayload);
  const payload = rawPayload as RawGenerateContentRequest & {
    generateContentRequest?: RawGenerateContentRequest;
  };
  ensureModelPresent(payload);

  if (payload.generateContentRequest) {
    const nested = {
      ...payload.generateContentRequest,
    };
    if (!nested.model) {
      nested.model = payload.model;
    }
    const normalized = normalizeGenerateContentRequest(nested);
    return {
      model: normalized.model,
      contents: normalized.contents,
    };
  }

  ensureContentsPresent(payload);
  const normalized = normalizeGenerateContentRequest(payload);
  return {
    model: normalized.model,
    contents: normalized.contents,
  };
}

export type ModelAlias = 'auto';

const MODEL_ALIASES: Record<ModelAlias, string> = {
  auto: 'gemini-2.5-pro',
};

const ALLOWED_MODELS = SUPPORTED_MODEL_SET;

function normalizeModelAlias(model: string): string {
  const baseModel = stripModelsPrefix(model.trim());
  const alias = baseModel as ModelAlias;
  if (alias in MODEL_ALIASES) {
    return MODEL_ALIASES[alias];
  }
  if (ALLOWED_MODELS.has(baseModel)) {
    return baseModel;
  }
  throw new HttpError(`Model "${model}" is not supported`, 404);
}

function stripModelsPrefix(model: string): string {
  if (model.startsWith(MODELS_PREFIX)) {
    return model.slice(MODELS_PREFIX.length);
  }
  return model;
}
