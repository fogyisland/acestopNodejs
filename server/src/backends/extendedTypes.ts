import type { ReleaseTaskFiles } from './types.js';

/**
 * 扩展能力定义：LoRA 运行时适配器、音频分析（LM Codes / 音乐理解）、
 * LoRA 训练、评分与 LRC。
 *
 * 这些能力只在 Python 后端（acestep-api）上存在；C++ 后端（ace-server）
 * 没有对应接口，实现里会抛出 501 明确说明，而不是静默失败。
 */

/** LoRA / LoKr 适配器运行状态 */
export interface BackendLoraStatus {
  /** 是否已加载适配器 */
  loaded: boolean;
  /** 是否参与推理 */
  active: boolean;
  /** 适配器强度 */
  scale: number;
  /** 适配器类型：lora / lokr / null */
  adapterType: string | null;
  /** 当前生效的适配器名 */
  activeAdapter: string | null;
  /** 已加载的适配器名列表 */
  adapters: string[];
  /** 每个适配器的强度 */
  scales: Record<string, number>;
}

export interface LoraLoadInput {
  /** 适配器目录或 safetensors 文件路径（推理服务所在机器的路径） */
  loraPath: string;
  /** 多适配器模式下的适配器名 */
  adapterName?: string | undefined;
}

export interface LoraScaleInput {
  scale: number;
  adapterName?: string | undefined;
}

/** LoRA 运行时管理能力 */
export interface LoraCapability {
  /** 当前推理后端是否提供该能力 */
  readonly supported: boolean;
  status(): Promise<BackendLoraStatus>;
  load(input: LoraLoadInput): Promise<BackendLoraStatus>;
  unload(): Promise<BackendLoraStatus>;
  toggle(useLora: boolean): Promise<BackendLoraStatus>;
  setScale(input: LoraScaleInput): Promise<BackendLoraStatus>;
}

/** 分析模式：codes 只提取音频语义编码，full 还要做音乐理解 */
export type AnalysisMode = 'codes' | 'full';

export interface AnalysisInput {
  mode: AnalysisMode;
  /** 人声语言，影响音乐理解的返回结果 */
  vocalLanguage?: string | undefined;
  /** 推理服务上的音频路径（不上传文件时使用） */
  srcAudioPath?: string | undefined;
}

/** 音频分析结果 */
export interface AudioAnalysisResult {
  mode: AnalysisMode;
  /** LM Codes：音频语义编码字符串 */
  audioCodes: string | null;
  bpm: number | null;
  keyScale: string;
  timeSignature: string;
  duration: number | null;
  genre: string;
  /** 音乐理解给出的描述 */
  caption: string;
  /** 音乐理解转写的歌词 */
  lyrics: string;
  language: string;
  message: string;
}

/** 音频分析能力（LM Codes 与音乐理解） */
export interface AnalysisCapability {
  readonly supported: boolean;
  analyze(input: AnalysisInput, files?: ReleaseTaskFiles): Promise<AudioAnalysisResult>;
}

/** LoRA 训练状态 */
export interface TrainingStatus {
  isTraining: boolean;
  shouldStop: boolean;
  /** 状态文本，例如 Idle / Training / Completed */
  status: string;
  currentStep: number;
  currentEpoch: number;
  currentLoss: number | null;
  /** 预处理张量目录 */
  tensorDir: string;
  stepsPerSecond: number;
  estimatedTimeRemaining: number;
  error: string | null;
  /** 训练日志尾部 */
  trainingLog: string;
}

/** 启动 LoRA 训练的参数 */
export interface TrainingStartInput {
  /** 预处理后的张量目录 */
  tensorDir: string;
  loraRank: number;
  loraAlpha: number;
  loraDropout: number;
  learningRate: number;
  trainEpochs: number;
  trainBatchSize: number;
  gradientAccumulation: number;
  saveEveryNEpochs: number;
  trainingShift: number;
  trainingSeed: number;
  /** 训练输出目录 */
  loraOutputDir: string;
  useFp8: boolean;
  gradientCheckpointing: boolean;
}

export interface TrainingExportInput {
  /** 导出目录 */
  exportPath: string;
  /** 训练输出目录 */
  loraOutputDir: string;
}

export interface TensorInfoInput {
  tensorDir: string;
}

export interface TensorInfoResult {
  datasetName: string;
  numSamples: number;
  customTag: string;
  tensorDir: string;
  message: string;
}

/** 数据集扫描参数 */
export interface DatasetScanInput {
  /** 音频目录（推理服务所在机器的路径） */
  audioDir: string;
  datasetName: string;
  customTag: string;
  tagPosition: string;
  allInstrumental: boolean;
}

export interface DatasetLoadInput {
  datasetPath: string;
}

/** 数据集预处理参数 */
export interface DatasetPreprocessInput {
  audioDir: string;
  datasetName: string;
  customTag: string;
  allInstrumental: boolean;
  /** 预处理输出目录 */
  outputDir: string;
}

export interface DatasetScanResult {
  message: string;
  datasetName: string;
  numSamples: number;
  labeledCount: number;
  customTag: string;
}

/** 预处理任务状态 */
export interface PreprocessStatus {
  status: string;
  current: number;
  total: number;
  progress: string;
  error: string | null;
  /** 预处理完成后的张量目录 */
  tensorDir: string;
}

/** LoRA 训练能力 */
export interface TrainingCapability {
  readonly supported: boolean;
  status(): Promise<TrainingStatus>;
  start(input: TrainingStartInput): Promise<TrainingStatus>;
  stop(): Promise<TrainingStatus>;
  export(input: TrainingExportInput): Promise<{ message: string; exportPath: string }>;
  tensorInfo(input: TensorInfoInput): Promise<TensorInfoResult>;
  scanDataset(input: DatasetScanInput): Promise<DatasetScanResult>;
  loadDataset(input: DatasetLoadInput): Promise<DatasetScanResult>;
  preprocessDataset(input: DatasetPreprocessInput): Promise<PreprocessStatus>;
  preprocessStatus(): Promise<PreprocessStatus>;
}

/** 评分与 LRC 的输入 */
export interface ScoringInput {
  /** 音频在推理服务上的路径 */
  audioPath: string;
  /** 歌词文本 */
  lyrics: string;
  vocalLanguage: string;
  /** 音频时长（秒） */
  duration: number | null;
}

export interface ScoreResult {
  /** 歌词对齐评分，越高越贴合；上游没给分数时为 null */
  score: number | null;
  /** 上游返回的完整评分明细 */
  details: Record<string, unknown>;
  message: string;
}

export interface LrcResult {
  /** LRC 格式歌词 */
  lrc: string;
  message: string;
}

/** 质量评分与 LRC 时间戳能力（需要 acestep-api 提供评分接口） */
export interface ScoringCapability {
  readonly supported: boolean;
  score(input: ScoringInput): Promise<ScoreResult>;
  lrc(input: ScoringInput): Promise<LrcResult>;
}
