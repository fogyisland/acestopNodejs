import type {
  ApiErrorBody,
  AudioAnalysisResponse,
  BackendInfo,
  BackendSwitchView,
  CloudConnectionTest,
  CloudSettingsInput,
  CloudSettingsView,
  DatasetScanResponse,
  FormatResponse,
  InferenceBackendKind,
  InitModelResponse,
  LoraStatus,
  LrcResponse,
  LyricsExpansionResponse,
  LyricsRequestInput,
  ModelsResponse,
  PlatformHealth,
  PreprocessStatus,
  QueryTasksResponse,
  RandomSampleResponse,
  ScoreResponse,
  StatsResponse,
  TaskListResponse,
  TaskView,
  TensorInfoResponse,
  TrainingStatus,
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
    if (init.signal?.aborted === true) throw error;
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

  queryTasks(taskIds: string[], signal?: AbortSignal): Promise<QueryTasksResponse> {
    return requestJson<QueryTasksResponse>('/api/tasks/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskIds }),
      signal,
    });
  },

  listTasks(limit = 100, offset = 0, options: { summary?: boolean } = {}): Promise<TaskListResponse> {
    const summary = options.summary === true ? '&summary=1' : '';
    return requestJson<TaskListResponse>(`/api/tasks?limit=${limit}&offset=${offset}${summary}`);
  },

  /** 轻量摘要：空闲心跳用，只返回总数与最新更新时间 */
  tasksSummary(): Promise<{ total: number; latestUpdatedAt: number; active: number }> {
    return requestJson<{ total: number; latestUpdatedAt: number; active: number }>('/api/tasks/summary');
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

  /* ---------- 扩展能力 ---------- */

  loraStatus(): Promise<LoraStatus> {
    return requestJson<LoraStatus>('/api/lora/status');
  },

  loadLora(loraPath: string, adapterName?: string): Promise<LoraStatus> {
    return postJson<LoraStatus>('/api/lora/load', {
      lora_path: loraPath,
      ...(adapterName === undefined ? {} : { adapter_name: adapterName }),
    });
  },

  unloadLora(): Promise<LoraStatus> {
    return postJson<LoraStatus>('/api/lora/unload', {});
  },

  toggleLora(useLora: boolean): Promise<LoraStatus> {
    return postJson<LoraStatus>('/api/lora/toggle', { use_lora: useLora });
  },

  setLoraScale(scale: number, adapterName?: string): Promise<LoraStatus> {
    return postJson<LoraStatus>('/api/lora/scale', {
      scale,
      ...(adapterName === undefined ? {} : { adapter_name: adapterName }),
    });
  },

  analyzeAudio(options: { mode: 'codes' | 'full'; vocalLanguage?: string; audio: File | null; srcAudioPath?: string }): Promise<AudioAnalysisResponse> {
    const form = new FormData();
    form.append('mode', options.mode);
    if (options.vocalLanguage !== undefined && options.vocalLanguage.length > 0) {
      form.append('vocal_language', options.vocalLanguage);
    }
    if (options.audio !== null) {
      form.append('audio', options.audio);
    }
    if (options.srcAudioPath !== undefined && options.srcAudioPath.length > 0) {
      form.append('src_audio_path', options.srcAudioPath);
    }
    return requestJson<AudioAnalysisResponse>('/api/analysis', { method: 'POST', body: form });
  },

  trainingStatus(): Promise<TrainingStatus> {
    return requestJson<TrainingStatus>('/api/training/status');
  },

  startTraining(body: Record<string, unknown>): Promise<TrainingStatus> {
    return postJson<TrainingStatus>('/api/training/start', body);
  },

  stopTraining(): Promise<TrainingStatus> {
    return postJson<TrainingStatus>('/api/training/stop', {});
  },

  exportTraining(exportPath: string, loraOutputDir: string): Promise<{ message: string; exportPath: string }> {
    return postJson<{ message: string; exportPath: string }>('/api/training/export', {
      export_path: exportPath,
      lora_output_dir: loraOutputDir,
    });
  },

  tensorInfo(tensorDir: string): Promise<TensorInfoResponse> {
    return postJson<TensorInfoResponse>('/api/training/tensor-info', { tensor_dir: tensorDir });
  },

  scanDataset(body: Record<string, unknown>): Promise<DatasetScanResponse> {
    return postJson<DatasetScanResponse>('/api/dataset/scan', body);
  },

  loadDataset(datasetPath: string): Promise<DatasetScanResponse> {
    return postJson<DatasetScanResponse>('/api/dataset/load', { dataset_path: datasetPath });
  },

  preprocessDataset(outputDir: string): Promise<PreprocessStatus> {
    return postJson<PreprocessStatus>('/api/dataset/preprocess', { output_dir: outputDir });
  },

  preprocessStatus(): Promise<PreprocessStatus> {
    return requestJson<PreprocessStatus>('/api/dataset/preprocess/status');
  },

  score(taskId: string, takeIndex = 0): Promise<ScoreResponse> {
    return postJson<ScoreResponse>('/api/score', { task_id: taskId, take_index: takeIndex });
  },

  lrc(taskId: string, takeIndex = 0): Promise<LrcResponse> {
    return postJson<LrcResponse>('/api/lrc', { task_id: taskId, take_index: takeIndex });
  },

  /* ---------- 云端模型设置 ---------- */

  cloudSettings(): Promise<CloudSettingsView> {
    return requestJson<CloudSettingsView>('/api/settings/cloud');
  },

  saveCloudSettings(body: CloudSettingsInput): Promise<CloudSettingsView> {
    return requestJson<CloudSettingsView>('/api/settings/cloud', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },

  clearCloudSettings(): Promise<CloudSettingsView> {
    return requestJson<CloudSettingsView>('/api/settings/cloud', { method: 'DELETE' });
  },

  testCloudConnection(body?: CloudSettingsInput): Promise<CloudConnectionTest> {
    return postJson<CloudConnectionTest>('/api/settings/cloud/test', body ?? {});
  },

  /* ---------- 推理后端切换 ---------- */

  backends(): Promise<BackendInfo> {
    return requestJson<BackendInfo>('/api/backends');
  },

  switchBackend(backend: InferenceBackendKind): Promise<BackendSwitchView> {
    return postJson<BackendSwitchView>('/api/backends/switch', { backend });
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
