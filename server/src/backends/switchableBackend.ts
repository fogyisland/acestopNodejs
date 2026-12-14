import type { Logger } from 'pino';
import { AppError } from '../errors.js';
import type { CreateTaskInput, FormatInputRequest, InitModelRequest } from '../schemas/taskSchemas.js';
import type { LyricsExpansionResult, LyricsRequest } from '../schemas/lyricsSchemas.js';
import type { GenerationOutput, StoredTask, TaskStatus } from '../types/task.js';
import type {
  AnalysisCapability,
  LoraCapability,
  ScoringCapability,
  TrainingCapability,
} from './extendedTypes.js';
import type {
  BackendFormatResult,
  BackendHealthResult,
  BackendInitModel,
  BackendModels,
  BackendRandomSample,
  BackendStats,
  BackendTaskState,
  FetchAudioOptions,
  InferenceBackend,
  RandomSampleType,
  ReleaseTaskFiles,
  UploadedAudioFile,
} from './types.js';

export type InferenceBackendKind = 'python' | 'cpp';

export interface SwitchableBackendOptions {
  /** 当前启用的后端 */
  initial: InferenceBackend;
  /** 按类型创建后端的工厂 */
  factories: Record<InferenceBackendKind, () => Promise<InferenceBackend>>;
  logger: Logger;
}

/**
 * 可切换的推理后端。
 *
 * 对外仍然是一个 `InferenceBackend`，内部按需替换实现：
 * 切换时先停掉当前后端（释放显存、结束托管的推理进程），再创建并启动新的后端。
 */
export class SwitchableBackend implements InferenceBackend {
  private current: InferenceBackend;
  private readonly factories: Record<InferenceBackendKind, () => Promise<InferenceBackend>>;
  private readonly logger: Logger;
  private switching: Promise<void> | null = null;

  constructor(options: SwitchableBackendOptions) {
    this.current = options.initial;
    this.factories = options.factories;
    this.logger = options.logger;
  }

  get kind(): InferenceBackendKind {
    return this.current.kind;
  }

  get upstreamBaseUrl(): string | null {
    return this.current.upstreamBaseUrl;
  }

  get lora(): LoraCapability {
    return this.current.lora;
  }

  get analysis(): AnalysisCapability {
    return this.current.analysis;
  }

  get training(): TrainingCapability {
    return this.current.training;
  }

  get scoring(): ScoringCapability {
    return this.current.scoring;
  }

  /** 切换到指定后端；并发调用共享同一次切换 */
  switchTo(kind: InferenceBackendKind): Promise<void> {
    if (kind === this.current.kind) return Promise.resolve();
    if (this.switching !== null) return this.switching;

    this.switching = this.performSwitch(kind).finally(() => {
      this.switching = null;
    });
    return this.switching;
  }

  private async performSwitch(kind: InferenceBackendKind): Promise<void> {
    const previous = this.current;
    this.logger.info({ from: previous.kind, to: kind }, '正在切换推理后端');

    await previous.close();

    let next: InferenceBackend;
    try {
      next = await this.factories[kind]();
      await next.start();
      // 等新后端真的就绪（拉起推理进程并通过健康检查），否则界面会以为切换失败
      await next.prepare?.();
    } catch (error) {
      // 新后端起不来时，把旧后端恢复回去，平台不至于没有推理能力
      this.logger.error({ err: error, to: kind }, '切换推理后端失败，尝试恢复原后端');
      try {
        await previous.start();
        this.current = previous;
      } catch (restoreError) {
        this.logger.error({ err: restoreError }, '原后端恢复失败');
        throw error;
      }
      throw error instanceof AppError
        ? error
        : new AppError(`切换到 ${kind} 后端失败：${error instanceof Error ? error.message : String(error)}`, 502, 'UPSTREAM_ERROR');
    }

    this.current = next;
    this.logger.info({ backend: kind }, '推理后端已切换');
  }

  async start(): Promise<void> {
    await this.current.start();
  }

  async prepare(): Promise<void> {
    await this.current.prepare?.();
  }

  async checkHealth(timeoutMs?: number): Promise<BackendHealthResult> {
    return this.current.checkHealth(timeoutMs);
  }

  async listModels(): Promise<BackendModels> {
    return this.current.listModels();
  }

  async initModel(input: InitModelRequest): Promise<BackendInitModel> {
    return this.current.initModel(input);
  }

  async stats(): Promise<BackendStats> {
    return this.current.stats();
  }

  async formatInput(input: FormatInputRequest): Promise<BackendFormatResult> {
    return this.current.formatInput(input);
  }

  async randomSample(sampleType: RandomSampleType): Promise<BackendRandomSample> {
    return this.current.randomSample(sampleType);
  }

  async expandLyrics(input: LyricsRequest): Promise<LyricsExpansionResult> {
    return this.current.expandLyrics(input);
  }

  async createTask(input: CreateTaskInput, files: ReleaseTaskFiles | undefined): Promise<StoredTask> {
    return this.current.createTask(input, files);
  }

  async queryTasks(taskIds: string[]): Promise<BackendTaskState[]> {
    return this.current.queryTasks(taskIds);
  }

  async fetchAudio(audioPath: string, options?: FetchAudioOptions): Promise<Response> {
    return this.current.fetchAudio(audioPath, options);
  }

  async releaseTaskOutputs?(task: StoredTask): Promise<void> {
    return this.current.releaseTaskOutputs?.(task);
  }

  async close(): Promise<void> {
    await this.current.close();
  }
}

/** 供路由层判断某个任务状态是否算「还在进行」 */
export function isActiveTaskStatus(status: TaskStatus): boolean {
  return status === 'queued' || status === 'running';
}

export type { GenerationOutput, UploadedAudioFile };
