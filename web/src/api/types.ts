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
  /** 推理服务地址（含端口） */
  address?: string | null;
  error?: { code: string; message: string };
}

export interface PlatformHealth {
  status: 'ok' | 'degraded';
  platform: {
    service: string;
    uptimeSeconds: number;
    /** 平台自己的监听地址（含端口） */
    host?: string;
    port?: number;
  };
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

/* ---------- 扩展能力：LoRA / 分析 / 训练 / 评分 ---------- */

export interface LoraStatus {
  loaded: boolean;
  active: boolean;
  scale: number;
  adapterType: string | null;
  activeAdapter: string | null;
  adapters: string[];
  scales: Record<string, number>;
}

export interface AudioAnalysisResponse {
  mode: 'codes' | 'full';
  audioCodes: string | null;
  bpm: number | null;
  keyScale: string;
  timeSignature: string;
  duration: number | null;
  genre: string;
  caption: string;
  lyrics: string;
  language: string;
  message: string;
}

export interface TrainingStatus {
  isTraining: boolean;
  shouldStop: boolean;
  status: string;
  currentStep: number;
  currentEpoch: number;
  currentLoss: number | null;
  tensorDir: string;
  stepsPerSecond: number;
  estimatedTimeRemaining: number;
  error: string | null;
  trainingLog: string;
}

export interface DatasetScanResponse {
  message: string;
  datasetName: string;
  numSamples: number;
  labeledCount: number;
  customTag: string;
}

export interface PreprocessStatus {
  status: string;
  current: number;
  total: number;
  progress: string;
  error: string | null;
  tensorDir: string;
}

export interface TensorInfoResponse {
  datasetName: string;
  numSamples: number;
  customTag: string;
  tensorDir: string;
  message: string;
}

export interface ScoreResponse {
  score: number | null;
  details: Record<string, unknown>;
  message: string;
}

export interface LrcResponse {
  lrc: string;
  message: string;
}

/** 云端模型设置（不含明文密钥） */
export interface CloudSettingsView {
  configured: boolean;
  baseUrl: string;
  model: string;
  temperature: number;
  timeoutMs: number;
  /** 密钥掩码，例如 sk-ab…wxyz */
  maskedKey: string;
  /** 配置来源：界面保存或环境变量 */
  source: 'env' | 'ui';
  /** 配置文件路径 */
  filePath: string;
}

export interface CloudSettingsInput {
  baseUrl: string;
  /** 留空表示沿用已保存的密钥 */
  apiKey?: string;
  model: string;
  temperature: number;
  timeoutMs: number;
}

export interface CloudConnectionTest {
  ok: boolean;
  latencyMs: number;
  model: string;
  reply: string;
}

/** 推理后端切换 */
export interface BackendSwitchView {
  current: InferenceBackendKind;
  changed: boolean;
  health: UpstreamHealth;
}

export interface BackendInfo {
  current: InferenceBackendKind;
  health: UpstreamHealth;
  /** 还有任务在生成，切换会被拒绝 */
  busy: boolean;
}
