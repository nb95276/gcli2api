export const SUPPORTED_MODELS = [
  'gemini-2.5-pro-preview-03-25',
  'gemini-2.5-pro-preview-05-06',
  'gemini-2.5-pro-preview-06-05',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.5-flash-preview-09-2025',
  'gemini-2.5-flash-image',
  'gemini-2.5-flash-image-preview',
  'gemini-3-pro-preview-11-2025',
  'gemini-3-pro-preview',
  'gemini-3-pro',
] as const;

export type SupportedModel = (typeof SUPPORTED_MODELS)[number];

export const SUPPORTED_MODEL_SET = new Set<string>(SUPPORTED_MODELS);
