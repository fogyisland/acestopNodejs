import type { FormatResponse, RandomSampleResponse, TaskRequestSummary } from '../api/types';

export type CreateMode = 'simple' | 'custom' | 'edit';

export const EDIT_TASK_TYPES = ['cover', 'repaint', 'extract', 'lego', 'complete'] as const;
export type EditTaskType = (typeof EDIT_TASK_TYPES)[number];

export const TRACK_CLASSES = [
  'vocals',
  'backing_vocals',
  'drums',
  'bass',
  'guitar',
  'keyboard',
  'percussion',
  'strings',
  'synth',
  'fx',
  'brass',
  'woodwinds',
] as const;

export interface TaskFormState {
  mode: CreateMode;
  sampleQuery: string;
  prompt: string;
  lyrics: string;
  vocalLanguage: string;
  audioFormat: string;
  bpm: string;
  keyScale: string;
  timeSignature: string;
  audioDuration: string;
  batchSize: string;
  thinking: boolean;
  useFormat: boolean;
  model: string;
  inferenceSteps: string;
  guidanceScale: string;
  useRandomSeed: boolean;
  seed: string;
  shift: string;
  inferMethod: string;
  timesteps: string;
  useAdg: boolean;
  cfgIntervalStart: string;
  cfgIntervalEnd: string;
  lmModelPath: string;
  lmBackend: string;
  lmTemperature: string;
  lmCfgScale: string;
  lmTopK: string;
  lmTopP: string;
  lmRepetitionPenalty: string;
  useCotCaption: boolean;
  useCotLanguage: boolean;
  constrainedDecoding: boolean;
  allowLmBatch: boolean;
  taskType: string;
  instruction: string;
  repaintingStart: string;
  repaintingEnd: string;
  chunkMaskMode: string;
  audioCoverStrength: string;
  repaintMode: string;
  repaintStrength: string;
  trackName: string;
  trackClasses: string[];
}

export interface TaskFiles {
  referenceAudio: File | null;
  sourceAudio: File | null;
}

export interface BuildTaskRequestResult {
  payload: Record<string, unknown>;
  error: string | null;
}

export const DEFAULT_TASK_FORM: TaskFormState = {
  mode: 'simple',
  sampleQuery: '',
  prompt: '',
  lyrics: '',
  vocalLanguage: '',
  audioFormat: 'mp3',
  bpm: '',
  keyScale: '',
  timeSignature: '',
  audioDuration: '',
  batchSize: '2',
  thinking: true,
  useFormat: false,
  model: '',
  inferenceSteps: '',
  guidanceScale: '',
  useRandomSeed: true,
  seed: '',
  shift: '',
  inferMethod: '',
  timesteps: '',
  useAdg: false,
  cfgIntervalStart: '',
  cfgIntervalEnd: '',
  lmModelPath: '',
  lmBackend: '',
  lmTemperature: '',
  lmCfgScale: '',
  lmTopK: '',
  lmTopP: '',
  lmRepetitionPenalty: '',
  useCotCaption: true,
  useCotLanguage: true,
  constrainedDecoding: true,
  allowLmBatch: true,
  taskType: 'cover',
  instruction: '',
  repaintingStart: '0',
  repaintingEnd: '',
  chunkMaskMode: 'auto',
  audioCoverStrength: '0.5',
  repaintMode: '',
  repaintStrength: '',
  trackName: 'vocals',
  trackClasses: [],
};

function setText(payload: Record<string, unknown>, key: string, value: string): void {
  const trimmed = value.trim();
  if (trimmed.length > 0) payload[key] = trimmed;
}

/** 数字字段：留空则不提交；非法输入原样交给网关校验，以便得到明确的错误提示 */
function setNumber(payload: Record<string, unknown>, key: string, value: string): void {
  const trimmed = value.trim();
  if (trimmed.length === 0) return;
  const parsed = Number(trimmed);
  payload[key] = Number.isNaN(parsed) ? trimmed : parsed;
}

/** 数字字符串转换为数字；留空或非法时返回 undefined（用于可选的元数据） */
export function parseOptionalNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  const parsed = Number(trimmed);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** 更新表单的单个字段 */
export function updateField<K extends keyof TaskFormState>(
  form: TaskFormState,
  key: K,
  value: TaskFormState[K],
): TaskFormState {
  return { ...form, [key]: value };
}

/**
 * 把表单状态转换为网关接受的参数。
 * 返回 error 时表示界面层面的必填项未满足，payload 不应提交。
 */
export function buildTaskRequest(form: TaskFormState, files: TaskFiles): BuildTaskRequestResult {
  const payload: Record<string, unknown> = {};

  setText(payload, 'model', form.model);
  setText(payload, 'audio_format', form.audioFormat);
  setNumber(payload, 'batch_size', form.batchSize);
  setNumber(payload, 'audio_duration', form.audioDuration);
  setText(payload, 'vocal_language', form.vocalLanguage);

  if (form.mode === 'simple') {
    if (form.sampleQuery.trim().length === 0) {
      return { payload, error: '请先描述你想要的歌曲' };
    }
    payload.sample_mode = true;
    payload.sample_query = form.sampleQuery.trim();
    payload.thinking = form.thinking;
    return { payload, error: null };
  }

  setText(payload, 'prompt', form.prompt);
  setText(payload, 'lyrics', form.lyrics);
  setNumber(payload, 'bpm', form.bpm);
  setText(payload, 'key_scale', form.keyScale);
  setText(payload, 'time_signature', form.timeSignature);
  setNumber(payload, 'inference_steps', form.inferenceSteps);
  setNumber(payload, 'guidance_scale', form.guidanceScale);
  payload.use_random_seed = form.useRandomSeed;
  if (!form.useRandomSeed) setNumber(payload, 'seed', form.seed);
  setNumber(payload, 'shift', form.shift);
  setText(payload, 'infer_method', form.inferMethod);
  setText(payload, 'timesteps', form.timesteps);
  payload.use_adg = form.useAdg;
  setNumber(payload, 'cfg_interval_start', form.cfgIntervalStart);
  setNumber(payload, 'cfg_interval_end', form.cfgIntervalEnd);
  setText(payload, 'lm_model_path', form.lmModelPath);
  setText(payload, 'lm_backend', form.lmBackend);
  setNumber(payload, 'lm_temperature', form.lmTemperature);
  setNumber(payload, 'lm_cfg_scale', form.lmCfgScale);
  setNumber(payload, 'lm_top_k', form.lmTopK);
  setNumber(payload, 'lm_top_p', form.lmTopP);
  setNumber(payload, 'lm_repetition_penalty', form.lmRepetitionPenalty);
  payload.use_cot_caption = form.useCotCaption;
  payload.use_cot_language = form.useCotLanguage;
  payload.constrained_decoding = form.constrainedDecoding;
  payload.allow_lm_batch = form.allowLmBatch;

  if (form.mode === 'custom') {
    if (form.prompt.trim().length === 0 && form.lyrics.trim().length === 0) {
      return { payload, error: '请填写音乐描述或歌词' };
    }
    payload.thinking = form.thinking;
    payload.use_format = form.useFormat;
    return { payload, error: null };
  }

  if (files.sourceAudio === null) {
    return { payload, error: '请先上传源音频' };
  }

  payload.task_type = form.taskType;
  setText(payload, 'instruction', form.instruction);

  if (form.taskType === 'cover') {
    setNumber(payload, 'audio_cover_strength', form.audioCoverStrength);
  }

  if (form.taskType === 'repaint') {
    setNumber(payload, 'repainting_start', form.repaintingStart);
    setNumber(payload, 'repainting_end', form.repaintingEnd);
    setText(payload, 'chunk_mask_mode', form.chunkMaskMode);
    setText(payload, 'repaint_mode', form.repaintMode);
    setNumber(payload, 'repaint_strength', form.repaintStrength);
  }

  if (form.taskType === 'extract' || form.taskType === 'lego') {
    if (form.trackName.length === 0) {
      return { payload, error: '请选择要处理的音轨' };
    }
    payload.track_name = form.trackName;
  }

  if (form.taskType === 'complete') {
    if (form.trackClasses.length === 0) {
      return { payload, error: '请至少选择一个音轨' };
    }
    payload.track_classes = [...form.trackClasses];
  }

  // cover / repaint / extract 直接基于源音频生成，上游会忽略 LM 相关开关
  if (form.taskType === 'lego' || form.taskType === 'complete') {
    payload.thinking = form.thinking;
  }

  return { payload, error: null };
}

/** 从历史任务恢复表单，用于在满意的结果上继续迭代 */
export function applyTaskRequest(form: TaskFormState, request: TaskRequestSummary): TaskFormState {
  const isEditTask = (EDIT_TASK_TYPES as readonly string[]).includes(request.taskType);
  const mode: CreateMode =
    request.sampleQuery.trim().length > 0 ? 'simple' : isEditTask ? 'edit' : 'custom';

  return {
    ...form,
    mode,
    sampleQuery: request.sampleQuery,
    prompt: request.prompt,
    lyrics: request.lyrics,
    model: request.model,
    thinking: request.thinking,
    batchSize: request.batchSize === null ? form.batchSize : String(request.batchSize),
    audioDuration: request.audioDuration === null ? '' : String(request.audioDuration),
    audioFormat: request.audioFormat ?? form.audioFormat,
    taskType: isEditTask ? request.taskType : form.taskType,
  };
}

export function applyRandomSample(form: TaskFormState, sample: RandomSampleResponse): TaskFormState {
  if (sample.sampleType === 'simple_mode') {
    return {
      ...form,
      mode: 'simple',
      sampleQuery: sample.description ?? '',
      vocalLanguage: sample.vocalLanguage ?? form.vocalLanguage,
    };
  }

  return {
    ...form,
    mode: 'custom',
    prompt: sample.caption ?? form.prompt,
    lyrics: sample.lyrics ?? form.lyrics,
    bpm: sample.bpm === null ? form.bpm : String(sample.bpm),
    keyScale: sample.keyScale ?? form.keyScale,
    timeSignature: sample.timeSignature ?? form.timeSignature,
    audioDuration: sample.duration === null ? form.audioDuration : String(sample.duration),
    vocalLanguage: sample.language ?? form.vocalLanguage,
    thinking: sample.think ?? form.thinking,
  };
}

export function applyFormatResult(form: TaskFormState, result: FormatResponse): TaskFormState {
  return {
    ...form,
    prompt: result.caption,
    lyrics: result.lyrics,
    bpm: result.bpm === null ? form.bpm : String(result.bpm),
    keyScale: result.keyScale.length > 0 ? result.keyScale : form.keyScale,
    timeSignature: result.timeSignature.length > 0 ? result.timeSignature : form.timeSignature,
    audioDuration: result.duration === null ? form.audioDuration : String(result.duration),
    vocalLanguage: result.vocalLanguage === 'unknown' ? form.vocalLanguage : result.vocalLanguage,
  };
}
