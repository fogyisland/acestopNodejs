export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface TaskRequestSummary {
  taskType: string;
  prompt: string;
  lyrics: string;
  sampleQuery: string;
  model: string;
  thinking: boolean;
  batchSize: number | null;
  audioDuration: number | null;
  audioFormat: string | null;
  hasReferenceAudio: boolean;
  hasSrcAudio: boolean;
}

export interface OutputMetas {
  bpm: number | null;
  duration: number | null;
  genres: string;
  keyScale: string;
  timeSignature: string;
}

export interface TaskOutput {
  index: number;
  audioUrl: string;
  status: number;
  createTime: number;
  prompt: string;
  lyrics: string;
  metas: OutputMetas;
  generationInfo: string;
  seedValue: string;
  lmModel: string;
  ditModel: string;
}

export interface TaskView {
  taskId: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  queuePosition: number | null;
  stage: string | null;
  progress: number | null;
  request: TaskRequestSummary;
  outputs: TaskOutput[];
  error: string | null;
}

export interface TaskListResponse {
  tasks: TaskView[];
  total: number;
  limit: number;
  offset: number;
}

export interface QueryTasksResponse {
  tasks: TaskView[];
}

export type InferenceBackendKind = 'python' | 'cpp';

export interface UpstreamHealth {
  backend: InferenceBackendKind;
  reachable: boolean;
  latencyMs: number;
  status?: string;
  service?: string | null;
  version?: string | null;
  modelsInitialized?: boolean;
  llmInitialized?: boolean;
  loadedModel?: string | null;
  loadedLmModel?: string | null;
  error?: { code: string; message: string };
}

export interface PlatformHealth {
  status: 'ok' | 'degraded';
  platform: { service: string; uptimeSeconds: number };
  upstream: UpstreamHealth;
  /** 云端大模型状态（不含密钥） */
  cloudLlm?: { configured: boolean; model: string };
}

export interface ModelInfo {
  name: string;
  isDefault: boolean;
  isLoaded: boolean;
  supportedTaskTypes: string[];
}

export interface LmModelInfo {
  name: string;
  isLoaded: boolean;
}

export interface ModelsResponse {
  models: ModelInfo[];
  defaultModel: string | null;
  lmModels: LmModelInfo[];
  loadedLmModel: string | null;
  llmInitialized: boolean;
}

export interface InitModelResponse {
  message: string;
  slot: number;
  loadedModel: string | null;
  loadedLmModel: string | null;
  models: ModelInfo[];
  lmModels: LmModelInfo[];
  llmInitialized: boolean;
}

export interface StatsResponse {
  jobs: {
    total: number | null;
    queued: number | null;
    running: number | null;
    succeeded: number | null;
    failed: number | null;
  };
  queueSize: number;
  queueMaxSize: number;
  avgJobSeconds: number | null;
}

export interface FormatResponse {
  caption: string;
  lyrics: string;
  bpm: number | null;
  keyScale: string;
  timeSignature: string;
  duration: number | null;
  vocalLanguage: string;
  /** 这次润色由谁完成 */
  engine?: LyricsEngine;
  /** 这次润色做了什么 */
  note?: string;
}

export interface RandomSampleResponse {
  sampleType: 'simple_mode' | 'custom_mode';
  description: string | null;
  instrumental: boolean | null;
  vocalLanguage: string | null;
  think: boolean | null;
  caption: string | null;
  lyrics: string | null;
  bpm: number | null;
  duration: number | null;
  keyScale: string | null;
  timeSignature: string | null;
  language: string | null;
}

export type LyricsEngine = 'cloud' | 'llm' | 'rule';

/** 歌词扩展引擎的中文名，界面上用来告诉用户这次是哪种引擎写的 */
export const LYRICS_ENGINE_LABELS: Record<LyricsEngine, string> = {
  cloud: '云端模型',
  llm: '本地语言模型',
  rule: '规则整理',
};

export interface LyricsExpansionResponse {
  lyrics: string;
  caption: string;
  bpm: number | null;
  keyScale: string;
  timeSignature: string;
  duration: number | null;
  vocalLanguage: string;
  engine: LyricsEngine;
  note: string;
}

export interface LyricsRequestInput {
  prompt: string;
  lyrics?: string;
  language?: string;
  duration?: number;
  sections?: number;
  style?: 'expand' | 'polish' | 'both';
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details: unknown;
  };
}
