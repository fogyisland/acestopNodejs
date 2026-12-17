import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';
import { AppError } from '../../errors.js';
import { toAppError } from '../../middleware/errorHandler.js';
import type { CreateTaskInput, FormatInputRequest, InitModelRequest } from '../../schemas/taskSchemas.js';
import type { LyricsExpansionResult, LyricsRequest } from '../../schemas/lyricsSchemas.js';
import { expandLyricsWithRules } from '../../services/lyrics.js';
import { createStoredTask } from '../../services/taskService.js';
import type { TaskStore } from '../../store/taskStore.js';
import type { GenerationOutput, StoredTask } from '../../types/task.js';
import type { AnalysisCapability, LoraCapability, ScoringCapability, TrainingCapability } from '../extendedTypes.js';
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
} from '../types.js';
import { assertCppTaskSupported, buildAceRequestPlan, buildFormatAceRequest, type AceRequestPlan } from './aceRequest.js';
import type { AceRequest, AceServerProps } from './aceServerSchemas.js';
import type { CppServerClient } from './cppServerClient.js';
import type { CppServerManager } from './cppServerManager.js';
import {
  createUnsupportedAnalysisCapability,
  createUnsupportedLoraCapability,
  createUnsupportedScoringCapability,
  createUnsupportedTrainingCapability,
} from './cppExtended.js';
import { getBuiltinRandomSample } from './samples.js';

export interface CppBackendOptions {
  client: CppServerClient;
  /** 为 null 表示推理进程由外部管理，平台不负责拉起 */
  manager: CppServerManager | null;
  store: TaskStore;
  logger: Logger;
  /** 生成的音频保存目录 */
  audioDir: string;
  /** 上传音频的临时目录 */
  tempDir: string;
  maxQueueSize: number;
  /** 推理服务返回“正忙”时重试的次数与间隔 */
  busyRetryCount?: number;
  busyRetryDelayMs?: number;
}

interface QueuedJob {
  taskId: string;
  input: CreateTaskInput;
  sourceAudioPath: string | null;
}

type RangeResult = { start: number; end: number } | 'unsatisfiable' | null;

const INTERRUPTED_MESSAGE = '平台重启，任务已中断，请重新提交。';
const DEFAULT_BUSY_RETRY_COUNT = 3;
const DEFAULT_BUSY_RETRY_DELAY_MS = 5_000;
const HEALTH_TIMEOUT_MS = 5_000;
const PROCESS_EXIT_WAIT_MS = 2_000;
const PROCESS_EXIT_POLL_MS = 50;
const PROPS_CACHE_TTL_MS = 3_000;

function parseRangeHeader(header: string, total: number): RangeResult {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return null;

  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (startText === '' && endText === '') return null;
  if (total === 0) return 'unsatisfiable';

  if (startText === '') {
    const suffixLength = Number(endText);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return null;
    const length = Math.min(suffixLength, total);
    return { start: total - length, end: total - 1 };
  }

  const start = Number(startText);
  if (!Number.isInteger(start) || start >= total) return 'unsatisfiable';

  const end = endText === '' ? total - 1 : Number(endText);
  if (!Number.isInteger(end) || end < start) return null;
  return { start, end: Math.min(end, total - 1) };
}

function mimeTypeFor(audioPath: string): string {
  const extension = extname(audioPath).toLowerCase();
  if (extension === '.mp3') return 'audio/mpeg';
  if (extension === '.wav') return 'audio/wav';
  return 'application/octet-stream';
}

function hasDetail(error: unknown, key: string): boolean {
  if (!(error instanceof AppError) || typeof error.details !== 'object' || error.details === null) return false;
  return (error.details as Record<string, unknown>)[key] === true;
}

function supportedTaskTypesFor(ditModelName: string): string[] {
  return /base/i.test(ditModelName) ? ['text2music', 'cover', 'repaint', 'lego'] : ['text2music', 'cover', 'repaint'];
}

/**
 * C++ 推理后端（ace-server）。
 * ace-server 是同步接口，没有任务队列，所以由网关在本地排队并逐个执行：
 * 创建任务 → 排队 →（可选）语言模型生成蓝图 → 合成 → 保存音频 → 更新历史。
 */
export class CppBackend implements InferenceBackend {
  readonly kind = 'cpp' as const;

  get upstreamBaseUrl(): string {
    return this.client.baseUrl;
  }

  /** ace-server 没有这些能力，实现里会抛出 501 并说明原因 */
  readonly lora: LoraCapability;
  readonly analysis: AnalysisCapability;
  readonly training: TrainingCapability;
  readonly scoring: ScoringCapability;

  private readonly client: CppServerClient;
  private readonly manager: CppServerManager | null;
  private readonly store: TaskStore;
  private readonly logger: Logger;
  private readonly audioDir: string;
  private readonly tempDir: string;
  private readonly maxQueueSize: number;
  private readonly busyRetryCount: number;
  private readonly busyRetryDelayMs: number;

  private readonly queue: QueuedJob[] = [];
  private isPumping = false;
  private isClosing = false;
  private readonly recentDurations: number[] = [];
  /** /props 结果缓存：推理进程配置在运行期间不变，健康检查与每次生成不必重复拉取 */
  private propsCache: { value: AceServerProps; expiresAt: number } | null = null;
  private propsInflight: Promise<AceServerProps> | null = null;

  constructor(options: CppBackendOptions) {
    this.client = options.client;
    this.manager = options.manager;
    this.store = options.store;
    this.logger = options.logger;
    this.audioDir = options.audioDir;
    this.tempDir = options.tempDir;
    this.maxQueueSize = options.maxQueueSize;
    this.busyRetryCount = options.busyRetryCount ?? DEFAULT_BUSY_RETRY_COUNT;
    this.busyRetryDelayMs = options.busyRetryDelayMs ?? DEFAULT_BUSY_RETRY_DELAY_MS;

    this.lora = createUnsupportedLoraCapability();
    this.analysis = createUnsupportedAnalysisCapability();
    this.training = createUnsupportedTrainingCapability();
    this.scoring = createUnsupportedScoringCapability();
  }

  async start(): Promise<void> {
    await mkdir(this.audioDir, { recursive: true });
    await mkdir(this.tempDir, { recursive: true });
    await this.recoverInterruptedTasks();

    if (this.manager !== null) {
      // 后台拉起推理进程，不阻塞平台启动；失败只记录日志，下一次生成时重试
      void this.manager
        .ensureRunning()
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          this.logger.warn({ reason }, 'C++ 推理进程启动失败，平台仍会运行；下一次生成时会重试');
        });
    }
  }

  /** 切换后端时调用：等推理进程真的就绪 */
  async prepare(): Promise<void> {
    await this.manager?.ensureRunning();
  }

  async checkHealth(timeoutMs: number = HEALTH_TIMEOUT_MS): Promise<BackendHealthResult> {
    if (this.manager !== null && !this.manager.isReady()) {
      return {
        reachable: false,
        backend: 'cpp',
        error: { code: 'UPSTREAM_UNAVAILABLE', message: 'C++ 推理进程未就绪；下一次生成时会自动拉起并等待加载完成' },
        address: this.client.baseUrl,
      };
    }

    try {
      await this.client.health(timeoutMs);
      const props = await this.getProps();
      return {
        reachable: true,
        backend: 'cpp',
        status: 'ok',
        service: 'ace-server',
        version: null,
        modelsInitialized: props.status.synth === 'ok',
        llmInitialized: props.status.lm === 'ok',
        loadedModel: basename(props.cli.dit) || null,
        loadedLmModel: basename(props.cli.lm) || null,
        address: this.client.baseUrl,
      };
    } catch (error) {
      const appError = toAppError(error);
      return {
        reachable: false,
        backend: 'cpp',
        error: { code: appError.code, message: appError.message },
        address: this.client.baseUrl,
      };
    }
  }

  async listModels(): Promise<BackendModels> {
    const props = await this.getProps();
    const ditName = basename(props.cli.dit);
    const lmName = basename(props.cli.lm);

    const models = ditName.length > 0
      ? [{ name: ditName, isDefault: true, isLoaded: props.status.synth === 'ok', supportedTaskTypes: supportedTaskTypesFor(ditName) }]
      : [];
    const lmModels = lmName.length > 0 ? [{ name: lmName, isLoaded: props.status.lm === 'ok' }] : [];

    return {
      models,
      defaultModel: models[0]?.name ?? null,
      lmModels,
      loadedLmModel: lmModels[0]?.name ?? null,
      llmInitialized: props.status.lm === 'ok',
    };
  }

  async initModel(_input: InitModelRequest): Promise<BackendInitModel> {
    throw new AppError(
      'C++ 推理后端的模型在启动时固定，不支持在线切换。请修改 .env 中的模型路径后重启平台。',
      400,
      'UPSTREAM_ERROR',
    );
  }

  async stats(): Promise<BackendStats> {
    const summary = this.store.summary();
    const average =
      this.recentDurations.length > 0
        ? this.recentDurations.reduce((total, value) => total + value, 0) / this.recentDurations.length
        : null;

    return {
      jobs: {
        total: summary.total,
        queued: summary.queued,
        running: summary.running,
        succeeded: summary.succeeded,
        failed: summary.failed,
      },
      queueSize: this.queue.length,
      queueMaxSize: this.maxQueueSize,
      avgJobSeconds: average,
    };
  }

  async formatInput(input: FormatInputRequest): Promise<BackendFormatResult> {
    const props = await this.getProps();

    // 没有语言模型时退化成规则整理：只统一歌词段落结构，保留原始描述与元数据
    if (props.status.lm === 'disabled') {
      const rule = expandLyricsWithRules({
        prompt: input.prompt,
        lyrics: input.lyrics,
        language: input.metadata?.language ?? '',
        duration: input.metadata?.duration ?? null,
        sections: null,
        style: 'polish',
      });
      return {
        caption: input.prompt,
        lyrics: rule.lyrics.length > 0 ? rule.lyrics : input.lyrics,
        bpm: input.metadata?.bpm ?? null,
        keyScale: input.metadata?.keyScale ?? '',
        timeSignature: input.metadata?.timeSignature ?? '',
        duration: input.metadata?.duration ?? null,
        vocalLanguage: input.metadata?.language ?? 'unknown',
        engine: 'rule',
        note: `当前推理服务没有加载语言模型，已改用规则整理。${rule.note}`,
      };
    }

    let enriched: AceRequest[];
    try {
      enriched = await this.client.runLm(buildFormatAceRequest(input));
    } catch (error) {
      if (hasDetail(error, 'pipelineMissing')) {
        throw new AppError('C++ 推理服务未加载语言模型（--lm），无法润色', 503, 'UPSTREAM_ERROR');
      }
      throw error;
    }

    const first = enriched[0];
    if (first === undefined) {
      throw new AppError('C++ 推理服务的语言模型没有返回结果', 502, 'UPSTREAM_ERROR');
    }

    return {
      caption: first.caption.length > 0 ? first.caption : input.prompt,
      lyrics: first.lyrics.length > 0 ? first.lyrics : input.lyrics,
      bpm: first.bpm > 0 ? first.bpm : null,
      keyScale: first.keyscale,
      timeSignature: first.timesignature,
      duration: first.duration > 0 ? first.duration : null,
      vocalLanguage: first.vocal_language.length > 0 ? first.vocal_language : 'unknown',
      engine: 'llm',
    };
  }

  async randomSample(sampleType: RandomSampleType): Promise<BackendRandomSample> {
    return getBuiltinRandomSample(sampleType);
  }

  async expandLyrics(input: LyricsRequest): Promise<LyricsExpansionResult> {
    const props = await this.getProps();

    if (props.status.lm === 'disabled') {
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
        note: `当前推理服务没有加载语言模型，已改用规则整理。${rule.note}`,
      };
    }

    const request: AceRequest = {
      caption: input.prompt,
      lyrics: input.lyrics,
      bpm: 0,
      duration: input.duration ?? 0,
      keyscale: '',
      timesignature: '',
      vocal_language: input.language,
      batch_size: 1,
      seed: -1,
      lm_temperature: 0.85,
      lm_cfg_scale: 2,
      lm_top_p: 0.9,
      lm_top_k: 0,
      lm_negative_prompt: '',
      use_cot_caption: true,
      audio_codes: '',
      inference_steps: 0,
      guidance_scale: 0,
      shift: 0,
      audio_cover_strength: 0.5,
      repainting_start: -1,
      repainting_end: -1,
      lego: '',
    };

    const enriched = (await this.client.runLm(request))[0];
    if (enriched === undefined) {
      throw new AppError('C++ 推理服务的语言模型没有返回结果', 502, 'UPSTREAM_ERROR');
    }

    // 语言模型负责写词，规则只做段落结构整理
    const tidied = expandLyricsWithRules({
      prompt: input.prompt,
      lyrics: enriched.lyrics,
      language: enriched.vocal_language,
      duration: enriched.duration > 0 ? enriched.duration : (input.duration ?? null),
      sections: input.sections ?? null,
      style: 'polish',
    });

    return {
      lyrics: tidied.lyrics.length > 0 ? tidied.lyrics : enriched.lyrics,
      caption: enriched.caption,
      bpm: enriched.bpm > 0 ? enriched.bpm : null,
      keyScale: enriched.keyscale,
      timeSignature: enriched.timesignature,
      duration: enriched.duration > 0 ? enriched.duration : null,
      vocalLanguage: enriched.vocal_language,
      engine: 'llm',
      note: '语言模型已重写歌词，平台再统一了段落标签与空行。',
    };
  }

  async createTask(input: CreateTaskInput, files: ReleaseTaskFiles | undefined): Promise<StoredTask> {
    assertCppTaskSupported(input, files);

    if (this.queue.length >= this.maxQueueSize) {
      throw new AppError(`任务队列已满（最多 ${this.maxQueueSize} 个等待中的任务），请稍后重试`, 429, 'UPSTREAM_ERROR', {
        details: { busy: true },
      });
    }

    const taskId = randomUUID();
    const sourceAudio = files?.sourceAudio;
    const sourceAudioPath = sourceAudio === undefined ? null : await this.persistUpload(taskId, sourceAudio.buffer, sourceAudio.originalName);

    const task = createStoredTask(
      input,
      files,
      { taskId, status: 'queued', queuePosition: this.queue.length + 1 },
      Date.now(),
    );
    await this.store.save(task);

    this.queue.push({ taskId, input, sourceAudioPath });
    setImmediate(() => {
      void this.pump();
    });
    return task;
  }

  async queryTasks(taskIds: string[]): Promise<BackendTaskState[]> {
    return taskIds.map((taskId) => {
      const task = this.store.get(taskId);
      if (task === undefined) {
        return {
          taskId,
          known: false,
          status: 'running',
          stage: null,
          progress: null,
          queuePosition: null,
          outputs: [],
          error: null,
        };
      }
      const queueIndex = this.queue.findIndex((job) => job.taskId === taskId);
      return {
        taskId,
        known: true,
        status: task.status,
        stage: task.stage,
        progress: task.progress,
        queuePosition: queueIndex >= 0 ? queueIndex + 1 : null,
        outputs: task.outputs,
        error: task.error,
      };
    });
  }

  async fetchAudio(audioPath: string, options: FetchAudioOptions = {}): Promise<Response> {
    let size: number;
    try {
      size = (await stat(audioPath)).size;
    } catch (error) {
      throw new AppError('音频文件不存在或已被清理', 404, 'NOT_FOUND', { cause: error });
    }

    let start = 0;
    let end = Math.max(0, size - 1);
    let status = 200;

    if (options.range !== undefined) {
      const parsed = parseRangeHeader(options.range, size);
      if (parsed === 'unsatisfiable') {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      if (parsed !== null) {
        start = parsed.start;
        end = parsed.end;
        status = 206;
      }
    }

    const stream = createReadStream(audioPath, { start, end });
    if (options.signal !== undefined) {
      options.signal.addEventListener('abort', () => stream.destroy(), { once: true });
    }

    const headers = new Headers({
      'Content-Type': mimeTypeFor(audioPath),
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
    });
    if (status === 206) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);

    return new Response(Readable.toWeb(stream), { status, headers });
  }

  /** 从历史中删除任务后，一并清理本地保存的音频文件 */
  async releaseTaskOutputs(task: StoredTask): Promise<void> {
    await this.deleteAudioFiles(task.outputs.map((output) => output.audioPath));
  }

  private async deleteAudioFiles(paths: string[]): Promise<void> {
    for (const audioPath of paths) {
      try {
        await rm(audioPath, { force: true });
      } catch (error) {
        this.logger.warn({ err: error, audioPath }, '清理音频文件失败');
      }
    }
  }

  async close(): Promise<void> {
    this.isClosing = true;
    this.propsCache = null;
    this.propsInflight = null;
    await this.manager?.stop();
  }

  /** 读取服务配置；短时间缓存并合并在途请求，避免轮询健康检查时反复请求 /props */
  private async getProps(): Promise<AceServerProps> {
    const cached = this.propsCache;
    if (cached !== null && cached.expiresAt > Date.now()) return cached.value;
    if (this.propsInflight !== null) return this.propsInflight;

    const promise = this.client
      .props()
      .then((value) => {
        this.propsCache = { value, expiresAt: Date.now() + PROPS_CACHE_TTL_MS };
        return value;
      })
      .catch((error: unknown) => {
        // 进程可能重启过，失败时丢弃缓存，下次请求重新读取
        this.propsCache = null;
        throw error;
      })
      .finally(() => {
        if (this.propsInflight === promise) this.propsInflight = null;
      });
    this.propsInflight = promise;
    return promise;
  }

  private async recoverInterruptedTasks(): Promise<void> {
    const interrupted = this.store
      .all()
      .filter((task) => task.status === 'queued' || task.status === 'running');
    if (interrupted.length === 0) return;

    const now = Date.now();
    await this.store.saveMany(
      interrupted.map((task) => ({
        ...task,
        status: 'failed' as const,
        queuePosition: null,
        stage: null,
        progress: null,
        outputs: [],
        error: INTERRUPTED_MESSAGE,
        updatedAt: now,
      })),
    );
    this.logger.warn({ count: interrupted.length }, '上次运行遗留的未完成任务已标记为失败');
  }

  private async persistUpload(taskId: string, buffer: Buffer, originalName: string): Promise<string> {
    const extension = extname(originalName).toLowerCase() || '.bin';
    const target = join(this.tempDir, `${taskId}${extension}`);
    await writeFile(target, buffer);
    return target;
  }

  private async pump(): Promise<void> {
    if (this.isPumping || this.isClosing) return;
    this.isPumping = true;
    try {
      while (this.queue.length > 0 && !this.isClosing) {
        const job = this.queue.shift();
        if (job !== undefined) await this.runJob(job);
      }
    } finally {
      this.isPumping = false;
    }
  }

  private async runJob(job: QueuedJob): Promise<void> {
    const startedAt = Date.now();
    await this.patchTask(job.taskId, (task) => ({
      ...task,
      status: 'running',
      queuePosition: null,
      stage: 'starting',
      progress: 0.02,
      error: null,
      updatedAt: startedAt,
    }), true);

    try {
      if (this.manager !== null) await this.manager.ensureRunning();

      const props = await this.getProps();
      if (props.status.synth === 'disabled') {
        throw new AppError('C++ 推理服务未加载合成管线（需要 --embedding --dit --vae）', 503, 'UPSTREAM_ERROR');
      }

      const plan = buildAceRequestPlan(job.input, {
        maxBatch: props.cli.max_batch,
        lmAvailable: props.status.lm !== 'disabled',
      });

      let requests = plan.requests;
      if (plan.runLm) {
        await this.patchTask(job.taskId, (task) => ({ ...task, stage: 'lm', progress: 0.1 }), false);
        const baseRequest = requests[0];
        if (baseRequest === undefined) throw new AppError('任务缺少生成参数', 500, 'INTERNAL_ERROR');
        requests = await this.callWithBusyRetry(() => this.client.runLm(baseRequest));
      }

      await this.patchTask(job.taskId, (task) => ({ ...task, stage: 'synth', progress: plan.runLm ? 0.4 : 0.1 }), false);
      const audioBuffers = await this.callWithBusyRetry(async () => {
        if (plan.withSourceAudio) {
          if (job.sourceAudioPath === null) throw new AppError('任务缺少源音频', 500, 'INTERNAL_ERROR');
          const sourceAudio = await this.readSourceAudio(job.sourceAudioPath);
          const request = requests[0];
          if (request === undefined) throw new AppError('任务缺少生成参数', 500, 'INTERNAL_ERROR');
          return this.client.runSynthWithAudio(request, sourceAudio, { wav: plan.outputWav });
        }
        return this.client.runSynth(requests, { wav: plan.outputWav });
      });

      await this.patchTask(job.taskId, (task) => ({ ...task, stage: 'saving', progress: 0.95 }), false);
      const outputs = await this.saveOutputs(job.taskId, requests, audioBuffers, plan, props);

      const finishedAt = Date.now();
      this.recordDuration((finishedAt - startedAt) / 1000);
      const saved = await this.patchTask(
        job.taskId,
        (task) => ({
          ...task,
          status: 'succeeded',
          stage: null,
          progress: null,
          outputs,
          error: null,
          updatedAt: finishedAt,
        }),
        true,
      );
      if (saved === null) {
        // 任务在运行期间被用户从历史中删除，清理刚生成的音频
        await this.deleteAudioFiles(outputs.map((output) => output.audioPath));
      }
    } catch (error) {
      // 连接中断时进程可能正在退出，稍等片刻以便把它的最后输出纳入错误信息
      await this.settleProcessState();
      const message = this.describeJobError(error);
      this.logger.warn({ err: error, taskId: job.taskId }, 'C++ 推理任务失败');
      await this.patchTask(
        job.taskId,
        (task) => ({
          ...task,
          status: 'failed',
          stage: null,
          progress: null,
          outputs: [],
          error: message,
          updatedAt: Date.now(),
        }),
        true,
      );
    } finally {
      if (job.sourceAudioPath !== null) {
        await rm(job.sourceAudioPath, { force: true }).catch((error: unknown) => {
          this.logger.warn({ err: error, path: job.sourceAudioPath }, '清理临时音频失败');
        });
      }
    }
  }

  private async patchTask(
    taskId: string,
    updater: (task: StoredTask) => StoredTask,
    persist: boolean,
  ): Promise<StoredTask | null> {
    const existing = this.store.get(taskId);
    if (existing === undefined) return null;

    const next = updater(existing);
    if (persist) {
      await this.store.save(next);
    } else {
      this.store.update(next);
    }
    return next;
  }

  private async callWithBusyRetry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (!hasDetail(error, 'busy') || attempt >= this.busyRetryCount) throw error;
        this.logger.info({ attempt: attempt + 1 }, 'C++ 推理服务正忙，稍后重试');
        await delay(this.busyRetryDelayMs);
      }
    }
  }

  private async readSourceAudio(path: string): Promise<UploadedAudioFile> {
    const buffer = await readFile(path);
    return { buffer, originalName: basename(path), mimeType: mimeTypeFor(path) };
  }

  private async saveOutputs(
    taskId: string,
    requests: AceRequest[],
    audioBuffers: Buffer[],
    plan: AceRequestPlan,
    props: AceServerProps,
  ): Promise<GenerationOutput[]> {
    const outputs: GenerationOutput[] = [];
    const createTime = Math.floor(Date.now() / 1000);
    const lmModel = basename(props.cli.lm);
    const ditModel = basename(props.cli.dit);

    for (let index = 0; index < audioBuffers.length; index += 1) {
      const buffer = audioBuffers[index];
      if (buffer === undefined || buffer.length === 0) continue;

      const request = requests[index] ?? requests[0];
      if (request === undefined) continue;

      const audioPath = join(this.audioDir, `${taskId}_${outputs.length}.${plan.extension}`);
      await writeFile(audioPath, buffer);

      outputs.push({
        index: outputs.length,
        audioId: this.store.resolveAudioId(audioPath),
        audioPath,
        status: 1,
        createTime,
        prompt: request.caption,
        lyrics: request.lyrics,
        metas: {
          bpm: request.bpm > 0 ? request.bpm : null,
          duration: request.duration > 0 ? request.duration : null,
          genres: '',
          keyScale: request.keyscale,
          timeSignature: request.timesignature,
        },
        generationInfo: plan.notes.join('；'),
        seedValue: request.seed >= 0 ? String(request.seed) : '',
        lmModel,
        ditModel,
      });
    }

    if (outputs.length === 0) {
      throw new AppError('C++ 推理服务没有返回音频文件', 502, 'UPSTREAM_ERROR');
    }
    return outputs;
  }

  private recordDuration(seconds: number): void {
    this.recentDurations.push(seconds);
    if (this.recentDurations.length > 20) this.recentDurations.shift();
  }

  /** 等待推理进程退出（最多几秒），用于区分“进程崩溃”和“单次请求失败” */
  private async settleProcessState(): Promise<void> {
    if (this.manager === null) return;
    const deadline = Date.now() + PROCESS_EXIT_WAIT_MS;
    while (this.manager.isRunning() && Date.now() < deadline) {
      await delay(PROCESS_EXIT_POLL_MS);
    }
  }

  private describeJobError(error: unknown): string {
    const message = error instanceof AppError ? error.message : error instanceof Error ? error.message : String(error);
    if (this.manager === null || this.manager.isRunning()) return message;

    // 进程已退出：从它最后的输出里找一行看起来像原因的说明
    const reason = this.manager
      .getRecentOutput()
      .filter((line) => /error|failed|fatal|out of/i.test(line))
      .at(-1);
    const suffix = reason === undefined ? '推理进程已退出，可能是显存不足或模型加载失败' : `推理进程已退出：${reason}`;
    return `${message}（${suffix}）`;
  }
}
