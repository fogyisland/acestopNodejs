import { z } from 'zod';

/**
 * ACE-Step 1.5 推理服务（acestep-api）响应结构。
 * 全部使用宽松对象：上游新增字段不会导致网关报错，缺失的非关键字段由网关兜底。
 */

export function envelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.looseObject({
    data: dataSchema,
    code: z.number(),
    error: z.string().nullish(),
    timestamp: z.number().optional(),
    extra: z.unknown().optional(),
  });
}

export const healthDataSchema = z.looseObject({
  status: z.string(),
  service: z.string().optional(),
  version: z.string().optional(),
  models_initialized: z.boolean().optional(),
  llm_initialized: z.boolean().optional(),
  loaded_model: z.string().nullish(),
  loaded_lm_model: z.string().nullish(),
});

export const modelSchema = z.looseObject({
  name: z.string(),
  is_default: z.boolean().optional(),
  is_loaded: z.boolean().optional(),
  supported_task_types: z.array(z.string()).optional(),
});

export const lmModelSchema = z.looseObject({
  name: z.string(),
  is_loaded: z.boolean().optional(),
});

export const modelInventorySchema = z.looseObject({
  models: z.array(modelSchema).default([]),
  default_model: z.string().nullish(),
  lm_models: z.array(lmModelSchema).default([]),
  loaded_lm_model: z.string().nullish(),
  llm_initialized: z.boolean().optional(),
});

export const initModelDataSchema = z.looseObject({
  message: z.string().optional(),
  slot: z.number().optional(),
  loaded_model: z.string().nullish(),
  loaded_lm_model: z.string().nullish(),
  models: z.array(modelSchema).default([]),
  lm_models: z.array(lmModelSchema).default([]),
  llm_initialized: z.boolean().optional(),
});

export const statsDataSchema = z.looseObject({
  jobs: z.looseObject({}).optional(),
  queue_size: z.number().optional(),
  queue_maxsize: z.number().optional(),
  avg_job_seconds: z.number().optional(),
});

export const releaseTaskDataSchema = z.looseObject({
  task_id: z.string().min(1),
  status: z.string().optional(),
  queue_position: z.number().int().nullish(),
});

export const queryResultItemSchema = z.looseObject({
  task_id: z.string(),
  status: z.number().int(),
  result: z.string().nullish(),
  progress_text: z.string().optional(),
});

export const queryResultDataSchema = z.array(queryResultItemSchema);

const numberOrString = z.union([z.number(), z.string()]).nullish();

export const formatInputDataSchema = z.looseObject({
  caption: z.string().nullish(),
  lyrics: z.string().nullish(),
  bpm: numberOrString,
  key_scale: z.string().nullish(),
  time_signature: z.string().nullish(),
  duration: numberOrString,
  vocal_language: z.string().nullish(),
});

export const randomSampleDataSchema = z.record(z.string(), z.unknown());

export type UpstreamHealth = z.infer<typeof healthDataSchema>;
export type UpstreamModel = z.infer<typeof modelSchema>;
export type UpstreamLmModel = z.infer<typeof lmModelSchema>;
export type UpstreamModelInventory = z.infer<typeof modelInventorySchema>;
export type UpstreamInitModel = z.infer<typeof initModelDataSchema>;
export type UpstreamStats = z.infer<typeof statsDataSchema>;
export type UpstreamReleaseTask = z.infer<typeof releaseTaskDataSchema>;
export type UpstreamQueryItem = z.infer<typeof queryResultItemSchema>;
export type UpstreamFormatResult = z.infer<typeof formatInputDataSchema>;
export type UpstreamRandomSample = z.infer<typeof randomSampleDataSchema>;

/**
 * `/query_result` 的 `result` 字段是 JSON 字符串，解析后的单条记录。
 * 字段全部为 unknown，由任务服务逐项归一化，容忍上游字段缺失或类型变化。
 */
export interface UpstreamResultItem {
  file?: unknown;
  wave?: unknown;
  status?: unknown;
  create_time?: unknown;
  env?: unknown;
  prompt?: unknown;
  lyrics?: unknown;
  metas?: unknown;
  generation_info?: unknown;
  seed_value?: unknown;
  lm_model?: unknown;
  dit_model?: unknown;
  progress?: unknown;
  stage?: unknown;
  error?: unknown;
}
