import type { Logger } from 'pino';
import type { BackendTaskState, ReleaseTaskFiles } from '../backends/types.js';
import type { CreateTaskInput } from '../schemas/taskSchemas.js';
import type { UpstreamQueryItem, UpstreamResultItem } from '../schemas/upstreamSchemas.js';
import type { TaskStore } from '../store/taskStore.js';
import type { GenerationOutput, StoredTask, TaskOutputView, TaskStatus, TaskView } from '../types/task.js';

export const LOST_TASK_MESSAGE = '推理服务已丢失该任务（可能重启过），请重新提交。';
export const UNKNOWN_TASK_MESSAGE = '任务不存在：推理服务和本地历史中都没有该任务的记录。';

export interface CreatedTaskInfo {
  taskId: string;
  status: TaskStatus;
  queuePosition: number | null;
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return String(value);
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 上游状态码：0 = 排队/进行中，1 = 成功，2 = 失败 */
export function mapUpstreamStatus(statusCode: number): TaskStatus {
  if (statusCode === 1) return 'succeeded';
  if (statusCode === 2) return 'failed';
  return 'running';
}

export function parseResultItems(result: string | null | undefined, logger: Logger): UpstreamResultItem[] {
  if (typeof result !== 'string' || result.trim().length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(result);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is UpstreamResultItem => isRecord(item));
    }
    return isRecord(parsed) ? [parsed] : [];
  } catch (error) {
    logger.warn({ err: error, resultPreview: result.slice(0, 200) }, '解析上游任务结果失败');
    return [];
  }
}

/** 兼容“原始文件路径”和“/v1/audio?path=...” 两种返回形式 */
export function extractAudioPath(file: unknown, logger: Logger): string | null {
  const raw = asString(file).trim();
  if (raw.length === 0) return null;

  if (raw.startsWith('/v1/audio') || raw.startsWith('http://') || raw.startsWith('https://')) {
    try {
      const url = new URL(raw, 'http://acestep.local');
      const audioPath = url.searchParams.get('path');
      return audioPath !== null && audioPath.trim().length > 0 ? audioPath : null;
    } catch (error) {
      logger.debug({ err: error, raw }, '解析音频地址失败');
      return null;
    }
  }
  return raw;
}

function buildOutputs(items: UpstreamResultItem[], store: TaskStore, logger: Logger): GenerationOutput[] {
  const outputs: GenerationOutput[] = [];

  for (const item of items) {
    const audioPath = extractAudioPath(item.file, logger);
    if (audioPath === null) continue;

    const metas = isRecord(item.metas) ? item.metas : {};
    outputs.push({
      index: outputs.length,
      audioId: store.resolveAudioId(audioPath),
      audioPath,
      status: asNumber(item.status) ?? 1,
      createTime: asNumber(item.create_time) ?? 0,
      prompt: asString(item.prompt),
      lyrics: asString(item.lyrics),
      metas: {
        bpm: asNumber(metas.bpm),
        duration: asNumber(metas.duration),
        genres: asString(metas.genres),
        keyScale: asString(metas.keyscale),
        timeSignature: asString(metas.timesignature),
      },
      generationInfo: asString(item.generation_info),
      seedValue: asString(item.seed_value),
      lmModel: asString(item.lm_model),
      ditModel: asString(item.dit_model),
    });
  }

  return outputs;
}

/** 把 Python 推理服务 `/query_result` 的单条记录归一化为后端任务状态 */
export function toBackendTaskState(raw: UpstreamQueryItem, store: TaskStore, logger: Logger): BackendTaskState {
  const items = parseResultItems(raw.result, logger);

  // 上游对未知任务固定返回 status=0 且结果为空数组
  if (raw.status === 0 && items.length === 0) {
    return {
      taskId: raw.task_id,
      known: false,
      status: 'running',
      stage: null,
      progress: null,
      queuePosition: null,
      outputs: [],
      error: null,
    };
  }

  const firstItem = items[0];
  // 上游把排队和生成中都用 0 表示，这里按 stage 区分
  const status = raw.status === 0 && asString(firstItem?.stage) === 'queued' ? 'queued' : mapUpstreamStatus(raw.status);

  let error: string | null = null;
  if (status === 'failed') {
    error =
      asString(firstItem?.error) || asString(firstItem?.generation_info) || '生成失败（推理服务未返回错误详情）';
  }

  return {
    taskId: raw.task_id,
    known: true,
    status,
    stage: asString(firstItem?.stage) || null,
    progress: asNumber(firstItem?.progress),
    queuePosition: null,
    outputs: buildOutputs(items, store, logger),
    error,
  };
}

export function createStoredTask(
  input: CreateTaskInput,
  files: ReleaseTaskFiles | undefined,
  created: CreatedTaskInfo,
  now: number,
): StoredTask {
  return {
    taskId: created.taskId,
    createdAt: now,
    updatedAt: now,
    status: created.status,
    queuePosition: created.queuePosition,
    stage: created.status === 'queued' ? 'queued' : null,
    progress: created.status === 'queued' ? 0 : null,
    request: {
      taskType: input.task_type,
      prompt: input.prompt ?? '',
      lyrics: input.lyrics ?? '',
      sampleQuery: input.sample_query ?? '',
      model: input.model ?? '',
      thinking: input.thinking ?? false,
      batchSize: input.batch_size ?? null,
      audioDuration: input.audio_duration ?? null,
      audioFormat: input.audio_format ?? null,
      hasReferenceAudio: Boolean(files?.referenceAudio) || input.reference_audio_path !== undefined,
      hasSrcAudio: Boolean(files?.sourceAudio) || input.src_audio_path !== undefined,
    },
    outputs: [],
    error: null,
  };
}

function createPlaceholderTask(taskId: string, outputs: GenerationOutput[], now: number): StoredTask {
  const firstOutput = outputs[0];
  const createdAt = firstOutput && firstOutput.createTime > 0 ? firstOutput.createTime * 1000 : now;
  return {
    taskId,
    createdAt,
    updatedAt: now,
    status: 'running',
    queuePosition: null,
    stage: null,
    progress: null,
    request: {
      taskType: 'text2music',
      prompt: firstOutput?.prompt ?? '',
      lyrics: firstOutput?.lyrics ?? '',
      sampleQuery: '',
      model: firstOutput?.ditModel ?? '',
      thinking: false,
      batchSize: null,
      audioDuration: null,
      audioFormat: null,
      hasReferenceAudio: false,
      hasSrcAudio: false,
    },
    outputs,
    error: null,
  };
}

/**
 * 把后端返回的任务状态合并进本地任务。
 * 返回 null 表示后端与本地都没有这个任务（调用方返回“任务不存在”的临时视图，不落盘）。
 */
export function mergeTaskState(
  existing: StoredTask | undefined,
  state: BackendTaskState,
  now: number,
): StoredTask | null {
  if (!state.known) {
    if (existing === undefined) return null;
    return {
      ...existing,
      status: 'failed',
      queuePosition: null,
      stage: null,
      progress: null,
      outputs: [],
      error: LOST_TASK_MESSAGE,
      updatedAt: now,
    };
  }

  const base = existing ?? createPlaceholderTask(state.taskId, state.outputs, now);
  return {
    ...base,
    status: state.status,
    queuePosition: state.status === 'queued' ? (state.queuePosition ?? base.queuePosition) : null,
    stage: state.stage,
    progress: state.progress,
    outputs: state.outputs.length > 0 || state.status !== 'succeeded' ? state.outputs : base.outputs,
    error: state.error,
    updatedAt: now,
  };
}

/**
 * 任务视图缓存：同一任务对象引用未变时直接复用上次构造的视图，
 * 避免每次列表/轮询都重新映射所有 outputs。使用 WeakMap 不增加内存压力。
 */
const taskViewCache = new WeakMap<StoredTask, TaskView>();

export function toTaskView(task: StoredTask): TaskView {
  const cached = taskViewCache.get(task);
  if (cached !== undefined) return cached;

  const outputs: TaskOutputView[] = task.outputs.map((output) => ({
    index: output.index,
    audioUrl: `/api/audio/${output.audioId}`,
    status: output.status,
    createTime: output.createTime,
    prompt: output.prompt,
    lyrics: output.lyrics,
    metas: output.metas,
    generationInfo: output.generationInfo,
    seedValue: output.seedValue,
    lmModel: output.lmModel,
    ditModel: output.ditModel,
  }));

  const view: TaskView = {
    taskId: task.taskId,
    status: task.status,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    queuePosition: task.queuePosition,
    stage: task.stage,
    progress: task.progress,
    request: task.request,
    outputs,
    error: task.error,
  };
  taskViewCache.set(task, view);
  return view;
}

export function toUnknownTaskView(taskId: string, now: number): TaskView {
  return {
    taskId,
    status: 'failed',
    createdAt: now,
    updatedAt: now,
    queuePosition: null,
    stage: null,
    progress: null,
    request: {
      taskType: 'text2music',
      prompt: '',
      lyrics: '',
      sampleQuery: '',
      model: '',
      thinking: false,
      batchSize: null,
      audioDuration: null,
      audioFormat: null,
      hasReferenceAudio: false,
      hasSrcAudio: false,
    },
    outputs: [],
    error: UNKNOWN_TASK_MESSAGE,
  };
}
