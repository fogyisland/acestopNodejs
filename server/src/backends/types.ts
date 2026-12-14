import type { CreateTaskInput, FormatInputRequest, InitModelRequest } from '../schemas/taskSchemas.js';
import type { LyricsExpansionResult, LyricsRequest } from '../schemas/lyricsSchemas.js';
import type { GenerationOutput, StoredTask, TaskStatus } from '../types/task.js';
import type { AnalysisCapability, LoraCapability, ScoringCapability, TrainingCapability } from './extendedTypes.js';

/** 网关转发给推理服务的上传文件（已在内存中） */
export interface UploadedAudioFile {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
}

export interface ReleaseTaskFiles {
  referenceAudio?: UploadedAudioFile | undefined;
  sourceAudio?: UploadedAudioFile | undefined;
}

export interface ModelView {
  name: string;
  isDefault: boolean;
  isLoaded: boolean;
  supportedTaskTypes: string[];
}

export interface LmModelView {
  name: string;
  isLoaded: boolean;
}

export interface BackendModels {
  models: ModelView[];
  defaultModel: string | null;
  lmModels: LmModelView[];
  loadedLmModel: string | null;
  llmInitialized: boolean;
}

export interface BackendInitModel extends BackendModels {
  message: string;
  slot: number;
  loadedModel: string | null;
}

export interface BackendStats {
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

export interface BackendFormatResult {
  caption: string;
  lyrics: string;
  bpm: number | null;
  keyScale: string;
  timeSignature: string;
  duration: number | null;
  vocalLanguage: string;
  /** 这次润色由谁完成：云端模型、本地语言模型或规则整理 */
  engine?: 'cloud' | 'llm' | 'rule';
  /** 这次润色做了什么，说明会返回给界面 */
  note?: string;
}

export type RandomSampleType = 'simple_mode' | 'custom_mode';

export interface BackendRandomSample {
  sampleType: RandomSampleType;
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

export interface BackendHealthOk {
  reachable: true;
  backend: 'python' | 'cpp';
  status: string;
  service: string | null;
  version: string | null;
  modelsInitialized: boolean;
  llmInitialized: boolean;
  loadedModel: string | null;
  loadedLmModel: string | null;
  /** 推理服务地址，界面上用来显示"后端 API 在哪个端口" */
  address: string | null;
}

export interface BackendHealthUnavailable {
  reachable: false;
  backend: 'python' | 'cpp';
  error: { code: string; message: string };
  /** 推理服务地址（连不上时也要显示，方便排查） */
  address: string | null;
}

export type BackendHealthResult = BackendHealthOk | BackendHealthUnavailable;

/** 推理后端返回的任务状态；known 为 false 表示后端和本地都没有这个任务 */
export interface BackendTaskState {
  taskId: string;
  known: boolean;
  status: TaskStatus;
  stage: string | null;
  progress: number | null;
  /** 后端已知时的队列位置；null 表示后端不提供，保留本地记录的值 */
  queuePosition: number | null;
  outputs: GenerationOutput[];
  error: string | null;
}

export interface FetchAudioOptions {
  range?: string | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * 推理后端抽象：Python（acestep-api）与 C++（ace-server）实现同一组方法，
 * 路由层只依赖这个接口，不关心底层是哪种推理服务。
 */
export interface InferenceBackend {
  readonly kind: 'python' | 'cpp';

  /** 推理服务地址（平台用它反向代理上游接口）；没有外部地址时为 null */
  readonly upstreamBaseUrl: string | null;

  /** LoRA / LoKr 运行时适配器管理（仅 Python 后端可用） */
  readonly lora: LoraCapability;
  /** 音频分析：LM Codes 与音乐理解（仅 Python 后端可用） */
  readonly analysis: AnalysisCapability;
  /** LoRA 训练与数据集管理（仅 Python 后端可用） */
  readonly training: TrainingCapability;
  /** 质量评分与 LRC 时间戳（仅 Python 后端可用） */
  readonly scoring: ScoringCapability;

  /** 启动时调用：C++ 后端负责拉起推理进程并恢复中断的任务 */
  start(): Promise<void>;

  /**
   * 切换后端后调用：确保推理服务真的就绪（拉起进程并等健康检查通过）。
   * 没实现时表示不需要额外准备。
   */
  prepare?(): Promise<void>;

  checkHealth(timeoutMs?: number): Promise<BackendHealthResult>;
  listModels(): Promise<BackendModels>;
  initModel(input: InitModelRequest): Promise<BackendInitModel>;
  stats(): Promise<BackendStats>;
  formatInput(input: FormatInputRequest): Promise<BackendFormatResult>;
  randomSample(sampleType: RandomSampleType): Promise<BackendRandomSample>;
  /** 歌词扩展 / 优化：优先用语言模型，没有语言模型时退化为规则整理 */
  expandLyrics(input: LyricsRequest): Promise<LyricsExpansionResult>;

  /** 创建任务并写入历史，返回已保存的任务记录 */
  createTask(input: CreateTaskInput, files: ReleaseTaskFiles | undefined): Promise<StoredTask>;
  queryTasks(taskIds: string[]): Promise<BackendTaskState[]>;
  fetchAudio(audioPath: string, options?: FetchAudioOptions): Promise<Response>;

  /** 可选：任务从历史中删除后清理其音频文件（C++ 后端在本地保存音频时实现） */
  releaseTaskOutputs?(task: StoredTask): Promise<void>;

  close(): Promise<void>;
}
