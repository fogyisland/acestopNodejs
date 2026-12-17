import { z } from 'zod';

export const TASK_TYPES = ['text2music', 'cover', 'repaint', 'lego', 'extract', 'complete'] as const;
export const EDIT_TASK_TYPES: ReadonlySet<string> = new Set(['cover', 'repaint', 'lego', 'extract', 'complete']);
export const AUDIO_FORMATS = ['flac', 'mp3', 'opus', 'aac', 'wav', 'wav32'] as const;

const TRUE_VALUES = new Set(['true', '1', 'yes', 'y', 'on']);
const FALSE_VALUES = new Set(['false', '0', 'no', 'n', 'off']);
const TIMESTEPS_PATTERN = /^\s*\d+(\.\d+)?\s*(,\s*\d+(\.\d+)?\s*)*$/;
const MODEL_NAME_PATTERN = /^[A-Za-z0-9._\-/\\]+$/;
const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/;

/**
 * 表单与 multipart 字段都是字符串，这里统一做类型归一化：
 * 空字符串视为“未提供”，数字字符串转为数字，布尔字符串转为布尔值。
 */
function toOptionalTextValue(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function toOptionalNumberValue(value: unknown): unknown {
  if (value === null) return undefined;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    const parsed = Number(trimmed);
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}

function toOptionalStringArrayValue(value: unknown): unknown {
  if (value === null) return undefined;
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : [trimmed];
  }
  return value;
}

function toOptionalBooleanValue(value: unknown): unknown {
  if (value === null) return undefined;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized.length === 0) return undefined;
    if (TRUE_VALUES.has(normalized)) return true;
    if (FALSE_VALUES.has(normalized)) return false;
  }
  return value;
}

const optionalText = (maxLength: number) =>
  z.string().max(maxLength).transform(toOptionalTextValue).optional();
const optionalNumber = (schema: z.ZodNumber) => z.preprocess(toOptionalNumberValue, schema.optional());
const optionalBoolean = () => z.preprocess(toOptionalBooleanValue, z.boolean().optional());

/** 音轨名称（extract / lego / complete 任务使用） */
const trackClassSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, '音轨名称只能包含字母、数字、下划线和连字符');
const optionalStringArray = () =>
  z.preprocess(toOptionalStringArrayValue, z.array(trackClassSchema).min(1).max(16).optional());

const modelNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(MODEL_NAME_PATTERN, '模型名称只能包含字母、数字、点、下划线、连字符和路径分隔符');

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || WINDOWS_ABSOLUTE_PATTERN.test(value) || value.startsWith('\\\\');
}

function hasTraversal(value: string): boolean {
  return value.split(/[\\/]/).includes('..');
}

/** 上游只接受相对路径且禁止 ".."，网关提前拦截并给出可读提示 */
const audioPathSchema = z
  .string()
  .max(1024)
  .refine((value) => !isAbsolutePath(value) && !hasTraversal(value), {
    message: '出于安全限制，音频路径只能是相对路径且不能包含 ".."；建议直接上传音频文件',
  });

/** 空字符串视为未提供：表单里的“默认”选项常以空字符串提交 */
function emptyToUndefined(value: unknown): unknown {
  return typeof value === 'string' && value.trim().length === 0 ? undefined : value;
}

const optionalEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(emptyToUndefined, z.enum(values).optional());

export const createTaskSchema = z
  .object({
    // 基础
    prompt: optionalText(20_000),
    lyrics: optionalText(50_000),
    thinking: optionalBoolean(),
    vocal_language: optionalText(32),
    audio_format: optionalEnum(AUDIO_FORMATS),

    // 一句话生成 / LM 润色
    sample_mode: optionalBoolean(),
    sample_query: optionalText(5_000),
    use_format: optionalBoolean(),

    // 模型
    model: modelNameSchema.optional(),

    // 音乐属性
    bpm: optionalNumber(z.number().int().min(30).max(300)),
    key_scale: optionalText(64),
    time_signature: optionalText(8),
    audio_duration: optionalNumber(z.number().min(10).max(600)),

    // 生成控制
    inference_steps: optionalNumber(z.number().int().min(1).max(200)),
    guidance_scale: optionalNumber(z.number().min(0).max(30)),
    use_random_seed: optionalBoolean(),
    seed: optionalNumber(z.number().int().min(-1).max(2_147_483_647)),
    batch_size: optionalNumber(z.number().int().min(1).max(8)),

    // DiT 高级参数
    shift: optionalNumber(z.number().min(1).max(5)),
    infer_method: optionalEnum(['ode', 'sde']),
    timesteps: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .max(2000)
        .regex(TIMESTEPS_PATTERN, 'timesteps 必须是英文逗号分隔的数字，例如 0.97,0.76,0.5,0.28,0.18,0.085,0')
        .optional(),
    ),
    use_adg: optionalBoolean(),
    cfg_interval_start: optionalNumber(z.number().min(0).max(1)),
    cfg_interval_end: optionalNumber(z.number().min(0).max(1)),

    // 5Hz 语言模型参数
    lm_model_path: modelNameSchema.optional(),
    lm_backend: optionalEnum(['vllm', 'pt', 'mlx']),
    lm_temperature: optionalNumber(z.number().min(0).max(2)),
    lm_cfg_scale: optionalNumber(z.number().min(0).max(20)),
    lm_negative_prompt: optionalText(2000),
    lm_top_k: optionalNumber(z.number().int().min(0).max(1000)),
    lm_top_p: optionalNumber(z.number().min(0).max(1)),
    lm_repetition_penalty: optionalNumber(z.number().min(0).max(2)),
    use_cot_caption: optionalBoolean(),
    use_cot_language: optionalBoolean(),
    constrained_decoding: optionalBoolean(),
    allow_lm_batch: optionalBoolean(),

    // 编辑 / 参考音频
    reference_audio_path: audioPathSchema.optional(),
    src_audio_path: audioPathSchema.optional(),
    task_type: z.preprocess(emptyToUndefined, z.enum(TASK_TYPES).default('text2music')),
    instruction: optionalText(2000),
    repainting_start: optionalNumber(z.number().min(0).max(36_000)),
    repainting_end: optionalNumber(z.number().min(-1).max(36_000)),
    chunk_mask_mode: optionalEnum(['auto', 'explicit']),
    audio_cover_strength: optionalNumber(z.number().min(0).max(1)),
    repaint_mode: optionalEnum(['conservative', 'balanced', 'aggressive']),
    repaint_strength: optionalNumber(z.number().min(0).max(1)),
    track_name: trackClassSchema.optional(),
    track_classes: optionalStringArray(),

    // 内部标记：由路由根据 multipart 上传情况注入，不转发给上游
    reference_audio_uploaded: z.boolean().optional(),
    src_audio_uploaded: z.boolean().optional(),
  })
  .superRefine((value, context) => {
    const isEditTask = EDIT_TASK_TYPES.has(value.task_type);

    if (isEditTask && !value.src_audio_uploaded && !value.src_audio_path) {
      context.addIssue({
        code: 'custom',
        path: ['src_audio'],
        message: '该任务类型需要源音频：请上传文件，或填写 src_audio_path',
      });
    }

    if (!isEditTask && !value.prompt && !value.lyrics && !value.sample_query) {
      context.addIssue({
        code: 'custom',
        path: ['prompt'],
        message: '请至少填写音乐描述、歌词或一句话需求中的一项',
      });
    }

    if (
      value.repainting_start !== undefined &&
      value.repainting_end !== undefined &&
      value.repainting_end !== -1 &&
      value.repainting_end <= value.repainting_start
    ) {
      context.addIssue({
        code: 'custom',
        path: ['repainting_end'],
        message: '重绘结束时间必须大于开始时间（-1 表示直到音频结尾）',
      });
    }

    if (
      value.cfg_interval_start !== undefined &&
      value.cfg_interval_end !== undefined &&
      value.cfg_interval_start > value.cfg_interval_end
    ) {
      context.addIssue({
        code: 'custom',
        path: ['cfg_interval_end'],
        message: 'CFG 结束比例不能小于开始比例',
      });
    }

    if (value.use_random_seed === false && value.seed === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['seed'],
        message: '关闭随机种子时必须指定 seed',
      });
    }
  });

export type CreateTaskInput = z.infer<typeof createTaskSchema>;

export interface UploadFlags {
  hasReferenceUpload: boolean;
  hasSourceUpload: boolean;
}

const INTERNAL_FIELDS = new Set(['reference_audio_uploaded', 'src_audio_uploaded']);

/** 生成转发给上游 `/release_task` 的参数：剔除内部字段与未提供的字段；上传文件时忽略同名路径参数 */
export function buildUpstreamTaskPayload(input: CreateTaskInput, uploads: UploadFlags): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (INTERNAL_FIELDS.has(key) || value === undefined) continue;
    if (uploads.hasReferenceUpload && key === 'reference_audio_path') continue;
    if (uploads.hasSourceUpload && key === 'src_audio_path') continue;
    payload[key] = value;
  }
  return payload;
}

export const queryTasksSchema = z.object({
  taskIds: z.array(z.string().min(1).max(128)).min(1).max(100),
});

export const listTasksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  /** 只返回摘要（裁剪长文本），列表页可用 summary=1 降低传输体积 */
  summary: z.enum(['0', '1']).optional(),
});

export const taskIdParamSchema = z.object({
  taskId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, '任务 ID 格式无效'),
});

export const audioIdParamSchema = z.object({
  audioId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, '音频 ID 格式无效'),
});

export const audioQuerySchema = z.object({
  download: z.enum(['0', '1', 'true', 'false']).optional(),
  filename: z.string().min(1).max(200).optional(),
});

export const formatInputSchema = z
  .object({
    prompt: z.string().max(20_000).default(''),
    lyrics: z.string().max(50_000).default(''),
    temperature: z.coerce.number().min(0).max(2).default(0.85),
    metadata: z
      .object({
        duration: z.coerce.number().min(0).max(600).optional(),
        bpm: z.coerce.number().int().min(30).max(300).optional(),
        keyScale: z.string().max(64).optional(),
        timeSignature: z.string().max(8).optional(),
        language: z.string().max(32).optional(),
      })
      .optional(),
  })
  .refine((value) => value.prompt.trim().length > 0 || value.lyrics.trim().length > 0, {
    message: '请先填写音乐描述或歌词',
    path: ['prompt'],
  });

export type FormatInputRequest = z.infer<typeof formatInputSchema>;

/** 转换为上游 `/format_input` 期望的 `param_obj` 字段名 */
export function buildUpstreamFormatPayload(input: FormatInputRequest): Record<string, unknown> {
  const paramObj: Record<string, unknown> = {};
  const metadata = input.metadata;
  if (metadata) {
    if (metadata.duration !== undefined) paramObj.duration = metadata.duration;
    if (metadata.bpm !== undefined) paramObj.bpm = metadata.bpm;
    if (metadata.keyScale !== undefined && metadata.keyScale !== '') paramObj.key = metadata.keyScale;
    if (metadata.timeSignature !== undefined && metadata.timeSignature !== '') {
      paramObj.time_signature = metadata.timeSignature;
    }
    if (metadata.language !== undefined && metadata.language !== '') paramObj.language = metadata.language;
  }
  return {
    prompt: input.prompt,
    lyrics: input.lyrics,
    temperature: input.temperature,
    param_obj: JSON.stringify(paramObj),
  };
}

export const randomSampleSchema = z.object({
  sampleType: z.enum(['simple_mode', 'custom_mode']).default('simple_mode'),
});

export const initModelSchema = z.object({
  model: modelNameSchema.optional(),
  slot: z.coerce.number().int().min(1).max(3).optional(),
  init_llm: optionalBoolean(),
  lm_model_path: modelNameSchema.optional(),
});

export type InitModelRequest = z.infer<typeof initModelSchema>;
