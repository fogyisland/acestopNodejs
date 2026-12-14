import { AppError } from '../../errors.js';
import type {
  AnalysisCapability,
  AnalysisInput,
  AudioAnalysisResult,
  BackendLoraStatus,
  DatasetLoadInput,
  DatasetPreprocessInput,
  DatasetScanInput,
  DatasetScanResult,
  LoraCapability,
  LoraLoadInput,
  LoraScaleInput,
  LrcResult,
  PreprocessStatus,
  ScoreResult,
  ScoringCapability,
  ScoringInput,
  TensorInfoInput,
  TensorInfoResult,
  TrainingCapability,
  TrainingExportInput,
  TrainingStartInput,
  TrainingStatus,
} from '../extendedTypes.js';
import type { ReleaseTaskFiles } from '../types.js';

/**
 * C++ 推理后端（ace-server）只提供 /synth、/lm、/props 三个接口，
 * 没有 LoRA、音频分析、训练与评分能力。
 *
 * 这里统一抛出 501 并说明原因，避免界面表现为"没有反应"。
 */
function unsupported(feature: string): never {
  throw new AppError(
    `C++ 推理后端（ace-server）不支持${feature}。该功能需要切换到 Python 后端（acestep-api）。`,
    501,
    'UNSUPPORTED_BACKEND',
  );
}

export function createUnsupportedLoraCapability(): LoraCapability {
  return {
    supported: false,
    status: async (): Promise<BackendLoraStatus> => unsupported('LoRA 运行时适配器'),
    load: async (_input: LoraLoadInput): Promise<BackendLoraStatus> => unsupported('LoRA 运行时适配器'),
    unload: async (): Promise<BackendLoraStatus> => unsupported('LoRA 运行时适配器'),
    toggle: async (_useLora: boolean): Promise<BackendLoraStatus> => unsupported('LoRA 运行时适配器'),
    setScale: async (_input: LoraScaleInput): Promise<BackendLoraStatus> => unsupported('LoRA 运行时适配器'),
  };
}

export function createUnsupportedAnalysisCapability(): AnalysisCapability {
  return {
    supported: false,
    analyze: async (_input: AnalysisInput, _files?: ReleaseTaskFiles): Promise<AudioAnalysisResult> =>
      unsupported('音频分析（LM Codes / 音乐理解）'),
  };
}

export function createUnsupportedTrainingCapability(): TrainingCapability {
  return {
    supported: false,
    status: async (): Promise<TrainingStatus> => unsupported('LoRA 训练'),
    start: async (_input: TrainingStartInput): Promise<TrainingStatus> => unsupported('LoRA 训练'),
    stop: async (): Promise<TrainingStatus> => unsupported('LoRA 训练'),
    export: async (_input: TrainingExportInput): Promise<{ message: string; exportPath: string }> =>
      unsupported('LoRA 训练'),
    tensorInfo: async (_input: TensorInfoInput): Promise<TensorInfoResult> => unsupported('LoRA 训练'),
    scanDataset: async (_input: DatasetScanInput): Promise<DatasetScanResult> => unsupported('LoRA 训练'),
    loadDataset: async (_input: DatasetLoadInput): Promise<DatasetScanResult> => unsupported('LoRA 训练'),
    preprocessDataset: async (_input: DatasetPreprocessInput): Promise<PreprocessStatus> => unsupported('LoRA 训练'),
    preprocessStatus: async (): Promise<PreprocessStatus> => unsupported('LoRA 训练'),
  };
}

export function createUnsupportedScoringCapability(): ScoringCapability {
  return {
    supported: false,
    score: async (_input: ScoringInput): Promise<ScoreResult> => unsupported('质量评分'),
    lrc: async (_input: ScoringInput): Promise<LrcResult> => unsupported('LRC 歌词时间戳'),
  };
}
