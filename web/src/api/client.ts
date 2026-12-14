import type {
  ApiErrorBody,
  FormatResponse,
  InitModelResponse,
  LyricsExpansionResponse,
  LyricsRequestInput,
  ModelsResponse,
  PlatformHealth,
  QueryTasksResponse,
  RandomSampleResponse,
  StatsResponse,
  TaskListResponse,
  TaskView,
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(message: string, status: number, code: string, details: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface TaskFiles {
  referenceAudio: File | null;
  sourceAudio: File | null;
}

export interface FormatRequest {
  prompt: string;
  lyrics: string;
  temperature?: number;
  metadata?: {
    duration?: number;
    bpm?: number;
    keyScale?: string;
    timeSignature?: string;
    language?: string;
  };
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { Accept: 'application/json', ...init.headers } });
  } catch (error) {
    console.warn('请求平台服务失败', { path, error });
    throw new ApiError('无法连接平台服务，请确认 Node 网关已启动', 0, 'NETWORK_ERROR', null);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch (error) {
      console.warn('平台返回了非 JSON 响应', { path, status: response.status, error });
    }
  }

  if (!response.ok) {
    const body = payload as ApiErrorBody | null;
    throw new ApiError(
      body?.error?.message ?? `请求失败（HTTP ${response.status}）`,
      response.status,
      body?.error?.code ?? 'HTTP_ERROR',
      body?.error?.details ?? null,
    );
  }

  return payload as T;
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return requestJson<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** 有音频文件时用 multipart 提交，否则用 JSON（与网关的两种提交方式对应） */
function buildTaskBody(payload: Record<string, unknown>, files: TaskFiles): BodyInit {
  if (files.referenceAudio === null && files.sourceAudio === null) {
    return JSON.stringify(payload);
  }

  const form = new FormData();
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) form.append(key, String(item));
    } else {
      form.append(key, String(value));
    }
  }
  if (files.referenceAudio !== null) form.append('reference_audio', files.referenceAudio);
  if (files.sourceAudio !== null) form.append('src_audio', files.sourceAudio);
  return form;
}

export const api = {
  health(): Promise<PlatformHealth> {
    return requestJson<PlatformHealth>('/api/health');
  },

  models(): Promise<ModelsResponse> {
    return requestJson<ModelsResponse>('/api/models');
  },

  initModel(body: { model?: string; slot?: number; init_llm?: boolean; lm_model_path?: string }): Promise<InitModelResponse> {
    return postJson<InitModelResponse>('/api/models/init', body);
  },

  stats(): Promise<StatsResponse> {
    return requestJson<StatsResponse>('/api/stats');
  },

  createTask(payload: Record<string, unknown>, files: TaskFiles): Promise<TaskView> {
    const hasFiles = files.referenceAudio !== null || files.sourceAudio !== null;
    return requestJson<TaskView>('/api/tasks', {
      method: 'POST',
      headers: hasFiles ? undefined : { 'Content-Type': 'application/json' },
      body: buildTaskBody(payload, files),
    });
  },

  queryTasks(taskIds: string[]): Promise<QueryTasksResponse> {
    return postJson<QueryTasksResponse>('/api/tasks/query', { taskIds });
  },

  listTasks(limit = 100, offset = 0): Promise<TaskListResponse> {
    return requestJson<TaskListResponse>(`/api/tasks?limit=${limit}&offset=${offset}`);
  },

  deleteTask(taskId: string): Promise<void> {
    return requestJson<void>(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
  },

  clearTasks(): Promise<void> {
    return requestJson<void>('/api/tasks', { method: 'DELETE' });
  },

  format(body: FormatRequest): Promise<FormatResponse> {
    return postJson<FormatResponse>('/api/format', body);
  },

  randomSample(sampleType: 'simple_mode' | 'custom_mode'): Promise<RandomSampleResponse> {
    return postJson<RandomSampleResponse>('/api/samples/random', { sampleType });
  },

  expandLyrics(input: LyricsRequestInput): Promise<LyricsExpansionResponse> {
    return postJson<LyricsExpansionResponse>('/api/lyrics', input);
  },
};

export function buildAudioUrl(audioUrl: string, options: { download?: boolean; filename?: string } = {}): string {
  if (!options.download) return audioUrl;
  const params = new URLSearchParams({ download: '1' });
  if (options.filename) params.set('filename', options.filename);
  return `${audioUrl}?${params.toString()}`;
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return '发生未知错误';
}
