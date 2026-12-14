import type { Logger } from 'pino';
import type { AceStepClient } from '../clients/acestepClient.js';
import { AppError } from '../errors.js';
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
} from './extendedTypes.js';
import type { ReleaseTaskFiles } from './types.js';

export interface PythonExtendedOptions {
  client: AceStepClient;
  logger: Logger;
}

/** 音频分析轮询上限（毫秒） */
const ANALYSIS_TIMEOUT_MS = 900_000;
/** 轮询间隔（毫秒） */
const ANALYSIS_POLL_INTERVAL_MS = 2_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
}

function asNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** 上游返回的适配器列表可能是字符串，也可能是带 name 的对象 */
function toAdapterNames(adapters: unknown): string[] {
  if (!Array.isArray(adapters)) return [];
  const names: string[] = [];
  for (const item of adapters) {
    if (typeof item === 'string') {
      names.push(item);
    } else if (isRecord(item) && typeof item.name === 'string') {
      names.push(item.name);
    }
  }
  return names;
}

function toLoraStatus(raw: {
  lora_loaded?: boolean | undefined;
  use_lora?: boolean | undefined;
  lora_scale?: number | undefined;
  adapter_type?: string | null | undefined;
  scales?: Record<string, number> | undefined;
  active_adapter?: string | null | undefined;
  adapters?: unknown[] | undefined;
}): BackendLoraStatus {
  return {
    loaded: raw.lora_loaded ?? false,
    active: raw.use_lora ?? false,
    scale: raw.lora_scale ?? 1,
    adapterType: raw.adapter_type ?? null,
    activeAdapter: raw.active_adapter ?? null,
    adapters: toAdapterNames(raw.adapters),
    scales: raw.scales ?? {},
  };
}

/**
 * Python 后端的扩展能力实现：
 * LoRA 运行时、音频分析（LM Codes / 音乐理解）、LoRA 训练、评分与 LRC。
 *
 * 这些接口都来自官方 acestep-api，网关只做参数转换与错误翻译。
 */
export function createPythonExtendedCapabilities(options: PythonExtendedOptions): {
  lora: LoraCapability;
  analysis: AnalysisCapability;
  training: TrainingCapability;
  scoring: ScoringCapability;
} {
  const { client, logger } = options;

  const lora: LoraCapability = {
    supported: true,
    async status(): Promise<BackendLoraStatus> {
      return toLoraStatus(await client.loraStatus());
    },
    async load(input: LoraLoadInput): Promise<BackendLoraStatus> {
      return toLoraStatus(await client.loadLora(input.loraPath, input.adapterName));
    },
    async unload(): Promise<BackendLoraStatus> {
      return toLoraStatus(await client.unloadLora());
    },
    async toggle(useLora: boolean): Promise<BackendLoraStatus> {
      return toLoraStatus(await client.toggleLora(useLora));
    },
    async setScale(input: LoraScaleInput): Promise<BackendLoraStatus> {
      return toLoraStatus(await client.setLoraScale(input.scale, input.adapterName));
    },
  };

  const analysis: AnalysisCapability = {
    supported: true,
    async analyze(input: AnalysisInput, files?: ReleaseTaskFiles): Promise<AudioAnalysisResult> {
      const payload: Record<string, unknown> = {
        thinking: false,
        full_analysis_only: input.mode === 'full',
        extract_codes_only: input.mode === 'codes',
      };
      if (input.vocalLanguage !== undefined && input.vocalLanguage.length > 0) {
        payload.vocal_language = input.vocalLanguage;
      }
      if (input.srcAudioPath !== undefined && input.srcAudioPath.length > 0) {
        payload.src_audio_path = input.srcAudioPath;
      }

      const released = await client.releaseTask(payload, files);
      const payloadResult = await waitForAnalysis(client, released.task_id, logger);

      const metas = isRecord(payloadResult.metas) ? payloadResult.metas : {};
      return {
        mode: input.mode,
        audioCodes: asString(payloadResult.audio_codes) || null,
        bpm: asNumberOrNull(metas.bpm),
        keyScale: asString(metas.keyscale),
        timeSignature: asString(metas.timesignature),
        duration: asNumberOrNull(metas.duration),
        genre: asString(metas.genres ?? metas.genre),
        caption: asString(payloadResult.prompt),
        lyrics: asString(payloadResult.lyrics),
        language: asString(payloadResult.language),
        message: asString(payloadResult.status_message) || '分析完成',
      };
    },
  };

  const training: TrainingCapability = {
    supported: true,
    async status(): Promise<TrainingStatus> {
      const raw = await client.trainingStatus();
      return toTrainingStatus(raw);
    },
    async start(input: TrainingStartInput): Promise<TrainingStatus> {
      const raw = await client.startTraining({
        tensor_dir: input.tensorDir,
        lora_rank: input.loraRank,
        lora_alpha: input.loraAlpha,
        lora_dropout: input.loraDropout,
        learning_rate: input.learningRate,
        train_epochs: input.trainEpochs,
        train_batch_size: input.trainBatchSize,
        gradient_accumulation: input.gradientAccumulation,
        save_every_n_epochs: input.saveEveryNEpochs,
        training_shift: input.trainingShift,
        training_seed: input.trainingSeed,
        lora_output_dir: input.loraOutputDir,
        use_fp8: input.useFp8,
        gradient_checkpointing: input.gradientCheckpointing,
      });
      return toTrainingStatus(raw);
    },
    async stop(): Promise<TrainingStatus> {
      return toTrainingStatus(await client.stopTraining());
    },
    async export(input: TrainingExportInput): Promise<{ message: string; exportPath: string }> {
      const raw = await client.exportTraining(input.exportPath, input.loraOutputDir);
      return {
        message: asString(raw.message) || '导出完成',
        exportPath: asString(raw.export_path) || input.exportPath,
      };
    },
    async tensorInfo(input: TensorInfoInput): Promise<TensorInfoResult> {
      const raw = await client.loadTensorInfo(input.tensorDir);
      return {
        datasetName: asString(raw.dataset_name) || '未命名数据集',
        numSamples: raw.num_samples ?? 0,
        customTag: asString(raw.custom_tag),
        tensorDir: asString(raw.tensor_dir) || input.tensorDir,
        message: asString(raw.message),
      };
    },
    async scanDataset(input: DatasetScanInput): Promise<DatasetScanResult> {
      const raw = await client.scanDataset({
        audio_dir: input.audioDir,
        dataset_name: input.datasetName,
        custom_tag: input.customTag,
        tag_position: input.tagPosition,
        all_instrumental: input.allInstrumental,
      });
      return {
        message: asString(raw.message) || '数据集扫描完成',
        datasetName: asString(raw.dataset_name) || input.datasetName,
        numSamples: raw.num_samples ?? 0,
        labeledCount: raw.labeled_count ?? 0,
        customTag: asString(raw.custom_tag) || input.customTag,
      };
    },
    async loadDataset(input: DatasetLoadInput): Promise<DatasetScanResult> {
      const raw = await client.loadDataset(input.datasetPath);
      return {
        message: asString(raw.message) || '数据集加载完成',
        datasetName: asString(raw.dataset_name),
        numSamples: raw.num_samples ?? 0,
        labeledCount: raw.labeled_count ?? 0,
        customTag: asString(raw.custom_tag),
      };
    },
    async preprocessDataset(input: DatasetPreprocessInput): Promise<PreprocessStatus> {
      const raw = await client.preprocessDataset({
        output_dir: input.outputDir,
        skip_existing: true,
      });
      return {
        status: asString(raw.status) || 'running',
        current: 0,
        total: 0,
        progress: asString(raw.message) || '预处理已启动',
        error: null,
        tensorDir: input.outputDir,
      };
    },
    async preprocessStatus(): Promise<PreprocessStatus> {
      const raw = await client.preprocessStatus();
      return toPreprocessStatus(raw, '');
    },
  };

  const scoring: ScoringCapability = {
    supported: true,
    async score(input: ScoringInput): Promise<ScoreResult> {
      const raw = await withAudioHint(
        client.scoreAudio({
          audio_path: input.audioPath,
          lyrics: input.lyrics,
          vocal_language: input.vocalLanguage,
          duration: input.duration,
        }),
        '评分',
      );
      const score = raw.score ?? raw.lyrics_score ?? raw.dit_score ?? null;
      const details: Record<string, unknown> = {};
      if (raw.scores !== undefined) details.scores = raw.scores;
      if (raw.report !== undefined) details.report = raw.report;
      if (raw.dit_score !== undefined && raw.dit_score !== null) details.dit_score = raw.dit_score;
      if (raw.lyrics_score !== undefined && raw.lyrics_score !== null) details.lyrics_score = raw.lyrics_score;
      return {
        score,
        details,
        message: asString(raw.message) || (score === null ? '推理服务没有返回评分' : '评分完成'),
      };
    },
    async lrc(input: ScoringInput): Promise<{ lrc: string; message: string }> {
      const raw = await withAudioHint(
        client.lrcAudio({
          audio_path: input.audioPath,
          lyrics: input.lyrics,
          vocal_language: input.vocalLanguage,
          duration: input.duration,
        }),
        'LRC 生成',
      );
      return {
        lrc: asString(raw.lrc_text),
        message: asString(raw.message) || 'LRC 生成完成',
      };
    },
  };

  return { lora, analysis, training, scoring };
}

function toTrainingStatus(raw: {
  is_training?: boolean | undefined;
  should_stop?: boolean | undefined;
  current_step?: number | undefined;
  current_epoch?: number | undefined;
  current_loss?: number | null | undefined;
  status?: string | undefined;
  tensor_dir?: string | undefined;
  training_log?: string | undefined;
  steps_per_second?: number | undefined;
  estimated_time_remaining?: number | undefined;
  error?: string | null | undefined;
}): TrainingStatus {
  return {
    isTraining: raw.is_training ?? false,
    shouldStop: raw.should_stop ?? false,
    status: raw.status ?? 'Idle',
    currentStep: raw.current_step ?? 0,
    currentEpoch: raw.current_epoch ?? 0,
    currentLoss: raw.current_loss ?? null,
    tensorDir: raw.tensor_dir ?? '',
    stepsPerSecond: raw.steps_per_second ?? 0,
    estimatedTimeRemaining: raw.estimated_time_remaining ?? 0,
    error: raw.error ?? null,
    trainingLog: raw.training_log ?? '',
  };
}

function toPreprocessStatus(
  raw: {
    status?: string | undefined;
    progress?: string | undefined;
    current?: number | undefined;
    total?: number | undefined;
    error?: string | null | undefined;
  },
  fallbackTensorDir: string,
): PreprocessStatus {
  return {
    status: raw.status ?? 'unknown',
    current: raw.current ?? 0,
    total: raw.total ?? 0,
    progress: raw.progress ?? '',
    error: raw.error ?? null,
    tensorDir: fallbackTensorDir,
  };
}

/** 解析 /query_result 的 result 字段（分析任务的返回不是数组） */
function parseAnalysisResult(raw: string | null | undefined): Record<string, unknown> {
  if (raw === null || raw === undefined || raw.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (Array.isArray(parsed)) {
    const first = parsed.find((item) => isRecord(item));
    return isRecord(first) ? first : {};
  }
  return isRecord(parsed) ? parsed : {};
}

/** 轮询直到分析任务结束 */
async function waitForAnalysis(
  client: AceStepClient,
  taskId: string,
  logger: Logger,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + ANALYSIS_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const items = await client.queryResult([taskId]);
    const item = items.find((entry) => entry.task_id === taskId) ?? items[0];
    if (item !== undefined) {
      if (item.status === 1) {
        return parseAnalysisResult(item.result);
      }
      if (item.status === 2) {
        throw new AppError('音频分析失败：推理服务返回了失败状态', 502, 'UPSTREAM_ERROR');
      }
    }
    await delay(ANALYSIS_POLL_INTERVAL_MS);
  }

  logger.warn({ taskId }, '音频分析超时');
  throw new AppError('音频分析超时，请稍后再试或缩短音频长度', 504, 'UPSTREAM_TIMEOUT');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 上游找不到音频时补一句解释：这类音频往往是由另一种后端生成的，
 * 文件并不在推理服务上。
 */
async function withAudioHint<T>(promise: Promise<T>, feature: string): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('HTTP 404')) {
      throw new AppError(
        `${feature}失败：推理服务上没有这条音频文件。它可能由另一种推理后端生成，只存在于本机。`,
        502,
        'UPSTREAM_ERROR',
        { cause: error },
      );
    }
    throw error;
  }
}
