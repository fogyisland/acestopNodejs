import { extname } from 'node:path';
import { AppError } from '../../errors.js';
import type { CreateTaskInput, FormatInputRequest } from '../../schemas/taskSchemas.js';
import type { ReleaseTaskFiles } from '../types.js';
import type { AceRequest } from './aceServerSchemas.js';

/** C++ 后端支持的任务类型：文生音乐，以及带源音频的翻唱、重绘、叠加音轨 */
const EDIT_TASK_TYPES: ReadonlySet<string> = new Set(['cover', 'repaint', 'lego']);
const UNSUPPORTED_TASK_TYPES: ReadonlySet<string> = new Set(['extract', 'complete']);
const SUPPORTED_AUDIO_FORMATS: ReadonlySet<string> = new Set(['mp3', 'wav', 'wav32']);
const SUPPORTED_SOURCE_EXTENSIONS: ReadonlySet<string> = new Set(['.wav', '.mp3']);

/** 文档约定的无人声条件；没有歌词时用它代替空字符串 */
export const INSTRUMENTAL_LYRICS = '[Instrumental]';

export interface AceRequestPlanContext {
  /** 服务允许的最大批量（/props 的 cli.max_batch） */
  maxBatch: number;
  /** 语言模型管线是否已配置 */
  lmAvailable: boolean;
}

export interface AceRequestPlan {
  /** 提交给 /lm 或 /synth 的请求；语言模型会按 batch_size 扩展成多条 */
  requests: AceRequest[];
  runLm: boolean;
  withSourceAudio: boolean;
  outputWav: boolean;
  extension: 'mp3' | 'wav';
  /** 写进生成结果的提示，例如批量被服务上限截断 */
  notes: string[];
}

/** 创建任务时校验 C++ 后端不支持的能力，给出可读的原因 */
export function assertCppTaskSupported(input: CreateTaskInput, files: ReleaseTaskFiles | undefined): void {
  if (UNSUPPORTED_TASK_TYPES.has(input.task_type)) {
    throw AppError.badRequest('C++ 推理后端暂不支持音轨分离（extract）和编曲补全（complete），请改用 Python 推理服务');
  }

  const audioFormat = input.audio_format ?? 'mp3';
  if (!SUPPORTED_AUDIO_FORMATS.has(audioFormat)) {
    throw AppError.badRequest(`C++ 推理后端只支持 MP3 和 WAV 输出，不支持 ${audioFormat}`);
  }

  if (files?.referenceAudio !== undefined || input.reference_audio_path !== undefined) {
    throw AppError.badRequest('C++ 推理后端不支持参考音频；需要用音频引导风格时请改用“翻唱”模式并上传源音频');
  }

  if (input.reference_audio_path !== undefined || input.src_audio_path !== undefined) {
    throw AppError.badRequest('C++ 推理后端只支持直接上传源音频，不支持填写服务器上的音频路径');
  }

  const sourceAudio = files?.sourceAudio;
  if (sourceAudio !== undefined) {
    const extension = extname(sourceAudio.originalName).toLowerCase();
    if (!SUPPORTED_SOURCE_EXTENSIONS.has(extension)) {
      throw AppError.badRequest('C++ 推理后端的源音频只支持 WAV 和 MP3 文件');
    }
  }

  const caption = (input.prompt ?? input.sample_query ?? '').trim();
  if (caption.length === 0) {
    throw AppError.badRequest('C++ 推理后端需要填写音乐描述');
  }
}

/** 把平台参数转换为 ace-server 的 AceRequest，并决定是否先调用语言模型 */
export function buildAceRequestPlan(input: CreateTaskInput, context: AceRequestPlanContext): AceRequestPlan {
  const taskType = input.task_type;
  const isEditTask = EDIT_TASK_TYPES.has(taskType);
  const notes: string[] = [];

  const requestedBatch = isEditTask ? 1 : Math.max(1, input.batch_size ?? 1);
  const batchSize = Math.min(requestedBatch, Math.max(1, context.maxBatch));
  if (batchSize < requestedBatch) {
    notes.push(`生成数量已按服务上限调整为 ${batchSize}`);
  }

  const lyrics = (input.lyrics ?? '').trim();
  const useLm = !isEditTask && input.thinking !== false && context.lmAvailable;
  if (!isEditTask && input.thinking !== false && !context.lmAvailable) {
    notes.push('语言模型未加载，已按纯 DiT 模式生成');
  }
  if (!isEditTask && input.thinking === false) {
    notes.push('已按纯 DiT 模式生成（未使用语言模型）');
  }

  const request: AceRequest = {
    caption: (input.prompt ?? input.sample_query ?? '').trim(),
    // 没有歌词且不经过语言模型时，用文档约定的无人声条件
    lyrics: lyrics.length > 0 ? lyrics : useLm ? '' : INSTRUMENTAL_LYRICS,
    bpm: input.bpm ?? 0,
    duration: input.audio_duration ?? 0,
    keyscale: input.key_scale ?? '',
    timesignature: input.time_signature ?? '',
    vocal_language: input.vocal_language ?? '',
    batch_size: batchSize,
    seed: input.use_random_seed === false && input.seed !== undefined ? input.seed : -1,
    lm_temperature: input.lm_temperature ?? 0.85,
    lm_cfg_scale: input.lm_cfg_scale ?? 2,
    lm_top_p: input.lm_top_p ?? 0.9,
    lm_top_k: input.lm_top_k ?? 0,
    lm_negative_prompt: input.lm_negative_prompt ?? '',
    use_cot_caption: input.use_cot_caption ?? true,
    audio_codes: '',
    inference_steps: input.inference_steps ?? 0,
    guidance_scale: input.guidance_scale ?? 0,
    shift: input.shift ?? 0,
    audio_cover_strength: taskType === 'cover' ? (input.audio_cover_strength ?? 0.5) : 0.5,
    // 只有重绘任务才激活重绘区间；-1 表示不启用
    repainting_start: taskType === 'repaint' ? (input.repainting_start ?? 0) : -1,
    repainting_end: taskType === 'repaint' ? (input.repainting_end ?? -1) : -1,
    lego: taskType === 'lego' ? (input.track_name ?? '') : '',
  };

  const outputWav = input.audio_format === 'wav' || input.audio_format === 'wav32';

  return {
    requests: [request],
    runLm: useLm,
    withSourceAudio: isEditTask,
    outputWav,
    extension: outputWav ? 'wav' : 'mp3',
    notes,
  };
}

/** 润色请求：只跑语言模型，取回补全后的描述、歌词与元数据 */
export function buildFormatAceRequest(input: FormatInputRequest): AceRequest {
  const metadata = input.metadata;
  return {
    caption: input.prompt,
    lyrics: input.lyrics,
    bpm: metadata?.bpm ?? 0,
    duration: metadata?.duration ?? 0,
    keyscale: metadata?.keyScale ?? '',
    timesignature: metadata?.timeSignature ?? '',
    vocal_language: metadata?.language ?? '',
    batch_size: 1,
    seed: -1,
    lm_temperature: input.temperature,
    lm_cfg_scale: 2,
    lm_top_p: 0.9,
    lm_top_k: 0,
    lm_negative_prompt: '',
    use_cot_caption: true,
    audio_codes: '',
    inference_steps: 0,
    guidance_scale: 0,
    shift: 0,
    audio_cover_strength: 0.5,
    repainting_start: -1,
    repainting_end: -1,
    lego: '',
  };
}
