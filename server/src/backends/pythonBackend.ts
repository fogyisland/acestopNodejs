import type { Logger } from 'pino';
import type { AceStepClient } from '../clients/acestepClient.js';
import { toAppError } from '../middleware/errorHandler.js';
import {
  buildUpstreamFormatPayload,
  buildUpstreamTaskPayload,
  type CreateTaskInput,
  type FormatInputRequest,
  type InitModelRequest,
} from '../schemas/taskSchemas.js';
import type { LyricsExpansionResult, LyricsRequest } from '../schemas/lyricsSchemas.js';
import { expandLyricsWithRules } from '../services/lyrics.js';
import { createStoredTask, toBackendTaskState } from '../services/taskService.js';
import { normalizeRandomSample, toModelView, toNumberOrNull } from '../services/upstreamView.js';
import type { TaskStore } from '../store/taskStore.js';
import type { StoredTask } from '../types/task.js';
import type {
  AnalysisCapability,
  LoraCapability,
  ScoringCapability,
  TrainingCapability,
} from './extendedTypes.js';
import { createPythonExtendedCapabilities } from './pythonExtended.js';
import type { PythonServiceManager } from './pythonServiceManager.js';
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
} from './types.js';

export interface PythonBackendOptions {
  client: AceStepClient;
  store: TaskStore;
  logger: Logger;
  /** 由平台托管 acestep-api 进程时提供，调用前会确保服务已就绪 */
  manager?: PythonServiceManager | null;
}

const HEALTH_CACHE_TTL_MS = 2_000;
const HEALTH_UNREACHABLE_CACHE_TTL_MS = 500;

/** Python 推理服务（acestep-api）后端：任务由上游排队执行，网关只做代理与归一化 */
export class PythonBackend implements InferenceBackend {
  readonly kind = 'python' as const;

  get upstreamBaseUrl(): string {
    return this.client.baseUrl;
  }

  readonly lora: LoraCapability;
  readonly analysis: AnalysisCapability;
  readonly training: TrainingCapability;
  readonly scoring: ScoringCapability;

  private readonly client: AceStepClient;
  private readonly store: TaskStore;
  private readonly logger: Logger;
  private readonly manager: PythonServiceManager | null;
  /** 健康检查结果短缓存 + 并发合并：多个面板/轮询同时探测时只打一次上游 */
  private healthCache: { result: BackendHealthResult; expiresAt: number } | null = null;
  private healthInflight: Promise<BackendHealthResult> | null = null;

  constructor(options: PythonBackendOptions) {
    this.client = options.client;
    this.store = options.store;
    this.logger = options.logger;
    this.manager = options.manager ?? null;

    const extended = createPythonExtendedCapabilities({ client: this.client, logger: this.logger });
    this.lora = extended.lora;
    this.analysis = extended.analysis;
    this.training = extended.training;
    this.scoring = extended.scoring;
  }

  /** 托管模式下先确保推理服务进程已经起来 */
  private async ensureRunning(): Promise<void> {
    await this.manager?.ensureRunning();
  }

  async start(): Promise<void> {
    // 托管模式下由平台拉起 acestep-api；非托管模式由用户自己部署
    // 这里只把进程拉起来，不等健康检查，避免拖慢平台启动
    await this.manager?.startBackground();
  }

  /** 切换后端时调用：等到推理服务真的可用 */
  async prepare(): Promise<void> {
    await this.ensureRunning();
  }

  async checkHealth(timeoutMs?: number): Promise<BackendHealthResult> {
    const cached = this.healthCache;
    if (cached !== null && cached.expiresAt > Date.now()) return cached.result;
    if (this.healthInflight !== null) return this.healthInflight;

    const task = this.probeHealth(timeoutMs)
      .then((result) => {
        // 不可达时缓存很短：下次探测能及时恢复；可达时缓存 2 秒
        const ttl = result.reachable ? HEALTH_CACHE_TTL_MS : HEALTH_UNREACHABLE_CACHE_TTL_MS;
        this.healthCache = { result, expiresAt: Date.now() + ttl };
        return result;
      })
      .finally(() => {
        if (this.healthInflight === task) this.healthInflight = null;
      });
    this.healthInflight = task;
    return task;
  }

  private async probeHealth(timeoutMs?: number): Promise<BackendHealthResult> {
    try {
      const health = await this.client.health({ timeoutMs });
      return {
        reachable: true,
        backend: 'python',
        status: health.status,
        service: health.service ?? null,
        version: health.version ?? null,
        modelsInitialized: health.models_initialized ?? false,
        llmInitialized: health.llm_initialized ?? false,
        loadedModel: health.loaded_model ?? null,
        loadedLmModel: health.loaded_lm_model ?? null,
        address: this.client.baseUrl,
      };
    } catch (error) {
      const appError = toAppError(error);
      // 托管模式下拉起失败的原因比「连接被拒绝」有用得多
      const startError = this.manager?.getLastStartError();
      return {
        reachable: false,
        backend: 'python',
        error: {
          code: appError.code,
          message: startError ?? appError.message,
        },
        address: this.client.baseUrl,
      };
    }
  }

  async listModels(): Promise<BackendModels> {
    await this.ensureRunning();
    const inventory = await this.client.listModels();
    return {
      models: inventory.models.map(toModelView),
      defaultModel: inventory.default_model ?? null,
      lmModels: inventory.lm_models.map((model) => ({ name: model.name, isLoaded: model.is_loaded ?? false })),
      loadedLmModel: inventory.loaded_lm_model ?? null,
      llmInitialized: inventory.llm_initialized ?? false,
    };
  }

  async initModel(input: InitModelRequest): Promise<BackendInitModel> {
    await this.ensureRunning();
    const result = await this.client.initModel({ ...input }, { timeoutMs: 1_800_000 });
    return {
      message: result.message ?? '模型初始化完成',
      slot: result.slot ?? 1,
      loadedModel: result.loaded_model ?? null,
      loadedLmModel: result.loaded_lm_model ?? null,
      models: result.models.map(toModelView),
      lmModels: result.lm_models.map((model) => ({ name: model.name, isLoaded: model.is_loaded ?? false })),
      defaultModel: result.loaded_model ?? null,
      llmInitialized: result.llm_initialized ?? false,
    };
  }

  async stats(): Promise<BackendStats> {
    await this.ensureRunning();
    const stats = await this.client.stats();
    const jobs: Record<string, unknown> = stats.jobs ?? {};
    return {
      jobs: {
        total: toNumberOrNull(jobs.total),
        queued: toNumberOrNull(jobs.queued),
        running: toNumberOrNull(jobs.running),
        succeeded: toNumberOrNull(jobs.succeeded),
        failed: toNumberOrNull(jobs.failed),
      },
      queueSize: stats.queue_size ?? 0,
      queueMaxSize: stats.queue_maxsize ?? 0,
      avgJobSeconds: stats.avg_job_seconds ?? null,
    };
  }

  async formatInput(input: FormatInputRequest): Promise<BackendFormatResult> {
    await this.ensureRunning();
    const result = await this.client.formatInput(buildUpstreamFormatPayload(input), { timeoutMs: 300_000 });
    return {
      caption: result.caption ?? input.prompt,
      lyrics: result.lyrics ?? input.lyrics,
      bpm: toNumberOrNull(result.bpm),
      keyScale: result.key_scale ?? '',
      timeSignature: result.time_signature ?? '',
      duration: toNumberOrNull(result.duration),
      vocalLanguage: result.vocal_language ?? 'unknown',
      engine: 'llm',
    };
  }

  async randomSample(sampleType: RandomSampleType): Promise<BackendRandomSample> {
    await this.ensureRunning();
    const sample = await this.client.createRandomSample(sampleType);
    return normalizeRandomSample(sampleType, sample);
  }

  async expandLyrics(input: LyricsRequest): Promise<LyricsExpansionResult> {
    try {
      const formatted = await this.formatInput({
        prompt: input.prompt,
        lyrics: input.lyrics,
        temperature: 0.85,
        metadata: {
          duration: input.duration,
          language: input.language.length > 0 ? input.language : undefined,
        },
      });

      // 语言模型负责写词，规则只做段落结构整理
      const tidied = expandLyricsWithRules({
        prompt: input.prompt,
        lyrics: formatted.lyrics,
        language: formatted.vocalLanguage,
        duration: formatted.duration ?? input.duration ?? null,
        sections: input.sections ?? null,
        style: 'polish',
      });

      return {
        lyrics: tidied.lyrics.length > 0 ? tidied.lyrics : formatted.lyrics,
        caption: formatted.caption,
        bpm: formatted.bpm,
        keyScale: formatted.keyScale,
        timeSignature: formatted.timeSignature,
        duration: formatted.duration ?? null,
        vocalLanguage: formatted.vocalLanguage,
        engine: 'llm',
        note: '语言模型已重写歌词，平台再统一了段落标签与空行。',
      };
    } catch (error) {
      const appError = toAppError(error);
      const rule = expandLyricsWithRules({
        prompt: input.prompt,
        lyrics: input.lyrics,
        language: input.language,
        duration: input.duration ?? null,
        sections: input.sections ?? null,
        style: input.style,
      });
      return {
        lyrics: rule.lyrics,
        caption: input.prompt,
        bpm: null,
        keyScale: '',
        timeSignature: '',
        duration: input.duration ?? null,
        vocalLanguage: input.language,
        engine: 'rule',
        note: `语言模型不可用（${appError.message}），已改用规则整理。${rule.note}`,
      };
    }
  }

  async createTask(input: CreateTaskInput, files: ReleaseTaskFiles | undefined): Promise<StoredTask> {
    await this.ensureRunning();
    const payload = buildUpstreamTaskPayload(input, {
      hasReferenceUpload: files?.referenceAudio !== undefined,
      hasSourceUpload: files?.sourceAudio !== undefined,
    });
    const release = await this.client.releaseTask(payload, files);
    const task = createStoredTask(
      input,
      files,
      {
        taskId: release.task_id,
        status: release.status === 'succeeded' ? 'succeeded' : 'queued',
        queuePosition: release.queue_position ?? null,
      },
      Date.now(),
    );
    await this.store.save(task);
    return task;
  }

  async queryTasks(taskIds: string[]): Promise<BackendTaskState[]> {
    await this.ensureRunning();
    const results = await this.client.queryResult(taskIds);
    return results.map((raw) => toBackendTaskState(raw, this.store, this.logger));
  }

  async fetchAudio(audioPath: string, options: FetchAudioOptions = {}): Promise<Response> {
    return this.client.fetchAudio(audioPath, options);
  }

  async close(): Promise<void> {
    this.healthCache = null;
    this.healthInflight = null;
    // 托管模式下结束 acestep-api 进程，释放显存
    await this.manager?.stop();
  }
}
