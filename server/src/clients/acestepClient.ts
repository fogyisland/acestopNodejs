import type { Logger } from 'pino';
import { z } from 'zod';
import type { FetchAudioOptions, ReleaseTaskFiles, UploadedAudioFile } from '../backends/types.js';
import { AppError } from '../errors.js';
import { toFile } from '../utils/files.js';
import { createTimeoutSignal } from '../utils/http.js';
import {
  datasetScanDataSchema,
  envelopeSchema,
  formatInputDataSchema,
  healthDataSchema,
  initModelDataSchema,
  loraMessageDataSchema,
  loraStatusDataSchema,
  modelInventorySchema,
  preprocessStatusDataSchema,
  queryResultDataSchema,
  randomSampleDataSchema,
  releaseTaskDataSchema,
  scoreDataSchema,
  statsDataSchema,
  tensorInfoDataSchema,
  trainingMessageDataSchema,
  trainingStatusDataSchema,
  type UpstreamDatasetScan,
  type UpstreamFormatResult,
  type UpstreamHealth,
  type UpstreamInitModel,
  type UpstreamLoraStatus,
  type UpstreamModelInventory,
  type UpstreamPreprocessStatus,
  type UpstreamQueryItem,
  type UpstreamRandomSample,
  type UpstreamReleaseTask,
  type UpstreamScore,
  type UpstreamStats,
  type UpstreamTensorInfo,
  type UpstreamTrainingStatus,
} from '../schemas/upstreamSchemas.js';

export type { FetchAudioOptions, ReleaseTaskFiles, UploadedAudioFile };

export interface RequestOptions {
  timeoutMs?: number;
}

export interface AceStepClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  audioTimeoutMs: number;
  logger: Logger;
  fetchImpl?: typeof fetch;
}

interface JsonRequestOptions {
  body?: unknown;
  form?: FormData;
  timeoutMs?: number;
}

/** 上游 4xx 中可以直接透传给调用方的状态码；其余一律视为网关故障（502） */
const PASSTHROUGH_STATUSES = new Set([400, 404, 415, 422, 429]);

/**
 * ACE-Step 1.5 推理服务（acestep-api）的 HTTP 客户端。
 * 负责鉴权、超时、响应解包与错误映射，调用方只需要处理平台自己的错误类型。
 */
export class AceStepClient {
  /** 推理服务地址，对外暴露给反向代理使用 */
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly audioTimeoutMs: number;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AceStepClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs;
    this.audioTimeoutMs = options.audioTimeoutMs;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async health(options: RequestOptions = {}): Promise<UpstreamHealth> {
    return this.requestJson('GET', '/health', healthDataSchema, { timeoutMs: options.timeoutMs });
  }

  async listModels(): Promise<UpstreamModelInventory> {
    // 官方 /v1/models 被 OpenRouter 兼容层占用，返回的是 OpenAI 格式；
    // 真正的模型清单在 /v1/model_inventory，老版本没有它时再回退。
    try {
      return await this.requestJson('GET', '/v1/model_inventory', modelInventorySchema);
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 404) {
        return this.requestJson('GET', '/v1/models', modelInventorySchema);
      }
      throw error;
    }
  }

  async initModel(payload: Record<string, unknown>, options: RequestOptions = {}): Promise<UpstreamInitModel> {
    return this.requestJson('POST', '/v1/init', initModelDataSchema, { body: payload, timeoutMs: options.timeoutMs });
  }

  async stats(): Promise<UpstreamStats> {
    return this.requestJson('GET', '/v1/stats', statsDataSchema);
  }

  async releaseTask(payload: Record<string, unknown>, files?: ReleaseTaskFiles): Promise<UpstreamReleaseTask> {
    const form = this.buildReleaseTaskForm(payload, files);
    if (form) {
      return this.requestJson('POST', '/release_task', releaseTaskDataSchema, { form });
    }
    return this.requestJson('POST', '/release_task', releaseTaskDataSchema, { body: payload });
  }

  async queryResult(taskIds: string[]): Promise<UpstreamQueryItem[]> {
    return this.requestJson('POST', '/query_result', queryResultDataSchema, { body: { task_id_list: taskIds } });
  }

  async formatInput(payload: Record<string, unknown>, options: RequestOptions = {}): Promise<UpstreamFormatResult> {
    return this.requestJson('POST', '/format_input', formatInputDataSchema, { body: payload, timeoutMs: options.timeoutMs });
  }

  async createRandomSample(sampleType: string): Promise<UpstreamRandomSample> {
    return this.requestJson('POST', '/create_random_sample', randomSampleDataSchema, { body: { sample_type: sampleType } });
  }

  /* ---------- 扩展能力：LoRA 运行时 ---------- */

  async loraStatus(): Promise<UpstreamLoraStatus> {
    return this.requestJson('GET', '/v1/lora/status', loraStatusDataSchema);
  }

  async loadLora(loraPath: string, adapterName?: string): Promise<UpstreamLoraStatus> {
    await this.requestJson('POST', '/v1/lora/load', loraMessageDataSchema, {
      body: adapterName === undefined ? { lora_path: loraPath } : { lora_path: loraPath, adapter_name: adapterName },
      timeoutMs: 600_000,
    });
    return this.loraStatus();
  }

  async unloadLora(): Promise<UpstreamLoraStatus> {
    await this.requestJson('POST', '/v1/lora/unload', loraMessageDataSchema, { timeoutMs: 600_000 });
    return this.loraStatus();
  }

  async toggleLora(useLora: boolean): Promise<UpstreamLoraStatus> {
    await this.requestJson('POST', '/v1/lora/toggle', loraMessageDataSchema, { body: { use_lora: useLora } });
    return this.loraStatus();
  }

  async setLoraScale(scale: number, adapterName?: string): Promise<UpstreamLoraStatus> {
    await this.requestJson('POST', '/v1/lora/scale', loraMessageDataSchema, {
      body: adapterName === undefined ? { scale } : { scale, adapter_name: adapterName },
    });
    return this.loraStatus();
  }

  /* ---------- 扩展能力：训练与数据集 ---------- */

  async trainingStatus(): Promise<UpstreamTrainingStatus> {
    return this.requestJson('GET', '/v1/training/status', trainingStatusDataSchema);
  }

  async startTraining(payload: Record<string, unknown>): Promise<UpstreamTrainingStatus> {
    await this.requestJson('POST', '/v1/training/start', trainingMessageDataSchema, { body: payload, timeoutMs: 600_000 });
    return this.trainingStatus();
  }

  async stopTraining(): Promise<UpstreamTrainingStatus> {
    await this.requestJson('POST', '/v1/training/stop', trainingMessageDataSchema, { body: {} });
    return this.trainingStatus();
  }

  async exportTraining(exportPath: string, loraOutputDir: string): Promise<UpstreamTrainingStatus & { export_path?: string }> {
    return this.requestJson('POST', '/v1/training/export', trainingMessageDataSchema, {
      body: { export_path: exportPath, lora_output_dir: loraOutputDir },
      timeoutMs: 900_000,
    });
  }

  async loadTensorInfo(tensorDir: string): Promise<UpstreamTensorInfo> {
    return this.requestJson('POST', '/v1/training/load_tensor_info', tensorInfoDataSchema, { body: { tensor_dir: tensorDir } });
  }

  async scanDataset(payload: Record<string, unknown>): Promise<UpstreamDatasetScan> {
    return this.requestJson('POST', '/v1/dataset/scan', datasetScanDataSchema, { body: payload, timeoutMs: 600_000 });
  }

  async loadDataset(datasetPath: string): Promise<UpstreamDatasetScan> {
    return this.requestJson('POST', '/v1/dataset/load', datasetScanDataSchema, { body: { dataset_path: datasetPath } });
  }

  async preprocessDataset(payload: Record<string, unknown>): Promise<UpstreamDatasetScan> {
    return this.requestJson('POST', '/v1/dataset/preprocess_async', datasetScanDataSchema, {
      body: payload,
      timeoutMs: 600_000,
    });
  }

  async preprocessStatus(): Promise<UpstreamPreprocessStatus> {
    return this.requestJson('GET', '/v1/dataset/preprocess_status', preprocessStatusDataSchema);
  }

  async preprocessStatusById(taskId: string): Promise<UpstreamPreprocessStatus> {
    return this.requestJson('GET', `/v1/dataset/preprocess_status/${encodeURIComponent(taskId)}`, preprocessStatusDataSchema);
  }

  /* ---------- 扩展能力：评分与 LRC（需要 acestep-api 提供对应接口） ---------- */

  async scoreAudio(payload: Record<string, unknown>): Promise<UpstreamScore> {
    return this.requestJson('POST', '/v1/score', scoreDataSchema, { body: payload, timeoutMs: 900_000 });
  }

  async lrcAudio(payload: Record<string, unknown>): Promise<UpstreamScore> {
    return this.requestJson('POST', '/v1/lrc', scoreDataSchema, { body: payload, timeoutMs: 900_000 });
  }

  /** 获取音频文件响应（原始 Response，由路由负责流式转发） */
  async fetchAudio(audioPath: string, options: FetchAudioOptions = {}): Promise<Response> {
    const url = new URL(`${this.baseUrl}/v1/audio`);
    url.searchParams.set('path', audioPath);

    const headers = this.buildAuthHeaders();
    if (options.range) headers.set('Range', options.range);

    const timeout = createTimeoutSignal(this.audioTimeoutMs, options.signal);

    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: 'GET', headers, signal: timeout.signal });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw this.toTransportError(error, this.audioTimeoutMs);
    } finally {
      // 响应头到达后不再限时，后续的音频流由路由边读边转发
      timeout.cancel();
    }

    if (!response.ok) {
      const detail = await this.readErrorDetail(response);
      throw this.toHttpError(response.status, detail);
    }
    return response;
  }

  private buildAuthHeaders(): Headers {
    const headers = new Headers();
    if (this.apiKey) headers.set('Authorization', `Bearer ${this.apiKey}`);
    return headers;
  }

  /** 有上传文件时用 multipart 转发，否则用 JSON（上游两条路径都支持） */
  private buildReleaseTaskForm(payload: Record<string, unknown>, files?: ReleaseTaskFiles): FormData | null {
    if (!files?.referenceAudio && !files?.sourceAudio) return null;

    const form = new FormData();
    for (const [key, value] of Object.entries(payload)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        for (const item of value) form.append(key, String(item));
      } else {
        form.append(key, String(value));
      }
    }

    if (files.referenceAudio) {
      form.append('reference_audio', this.toFile(files.referenceAudio));
    }
    if (files.sourceAudio) {
      form.append('src_audio', this.toFile(files.sourceAudio));
    }
    return form;
  }

  private toFile(file: UploadedAudioFile): File {
    return toFile(file);
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    dataSchema: z.ZodType<T>,
    options: JsonRequestOptions = {},
  ): Promise<T> {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const timeout = createTimeoutSignal(timeoutMs);
    try {
      return await this.executeJson(method, path, dataSchema, options, timeout.signal);
    } catch (error) {
      throw this.toTransportError(error, timeoutMs);
    } finally {
      timeout.cancel();
    }
  }

  private async executeJson<T>(
    method: 'GET' | 'POST',
    path: string,
    dataSchema: z.ZodType<T>,
    options: JsonRequestOptions,
    signal: AbortSignal,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    const headers = this.buildAuthHeaders();

    let body: RequestInit['body'];
    if (options.form) {
      body = options.form;
    } else if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(options.body);
    }

    const response = await this.fetchImpl(url, { method, headers, body, signal });

    if (!response.ok) {
      const detail = await this.readErrorDetail(response);
      throw this.toHttpError(response.status, detail);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new AppError('ACE-Step 推理服务返回了无法解析的响应', 502, 'UPSTREAM_ERROR', { cause: error });
    }

    const envelopeResult = envelopeSchema(z.unknown()).safeParse(payload);
    if (!envelopeResult.success) {
      this.logger.warn({ issues: envelopeResult.error.issues.slice(0, 5), path }, '上游响应结构与预期不符');
      throw new AppError('ACE-Step 推理服务返回的数据格式与预期不符', 502, 'UPSTREAM_ERROR', {
        details: envelopeResult.error.issues.slice(0, 5).map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }

    // 业务错误时上游的 data 通常为 null，先判断状态再校验 data，避免把错误信息覆盖成“格式不符”
    const envelope = envelopeResult.data;
    if (envelope.code !== 200 || (envelope.error !== null && envelope.error !== undefined)) {
      throw this.toEnvelopeError(envelope.code, envelope.error ?? null);
    }

    const dataResult = dataSchema.safeParse(envelope.data);
    if (!dataResult.success) {
      this.logger.warn({ issues: dataResult.error.issues.slice(0, 5), path }, '上游响应数据与预期不符');
      throw new AppError('ACE-Step 推理服务返回的数据格式与预期不符', 502, 'UPSTREAM_ERROR', {
        details: dataResult.error.issues.slice(0, 5).map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
    }
    return dataResult.data;
  }

  private toTransportError(error: unknown, timeoutMs: number): AppError {
    if (error instanceof AppError) return error;

    const errorName = error instanceof Error ? error.name : '';
    if (errorName === 'TimeoutError' || errorName === 'AbortError') {
      return new AppError(
        `ACE-Step 推理服务在 ${timeoutMs} 毫秒内没有响应（${this.baseUrl}）`,
        504,
        'UPSTREAM_TIMEOUT',
        { cause: error },
      );
    }
    return AppError.upstreamUnavailable(this.baseUrl, error);
  }

  private toHttpError(status: number, detail: string): AppError {
    if (status === 401 || status === 403) {
      if (detail.includes('path outside allowed directory')) {
        return new AppError(
          `推理服务上没有这个音频文件（${detail}）。它可能由另一种推理后端生成，只存在于本机。`,
          404,
          'NOT_FOUND',
          { details: { upstreamStatus: status } },
        );
      }
      return new AppError(
        `ACE-Step 推理服务拒绝了请求（HTTP ${status}）：${detail}。请检查 ACESTEP_API_KEY 是否与推理服务一致。`,
        502,
        'UPSTREAM_ERROR',
        { details: { upstreamStatus: status } },
      );
    }
    const statusCode = PASSTHROUGH_STATUSES.has(status) ? status : 502;
    const hint = status === 429 ? '推理服务队列已满，请稍后重试。' : '';
    return new AppError(`ACE-Step 推理服务返回错误（HTTP ${status}）：${detail}${hint}`, statusCode, 'UPSTREAM_ERROR', {
      details: { upstreamStatus: status },
    });
  }

  private toEnvelopeError(code: number, error: string | null): AppError {
    const message = error ?? `业务状态码 ${code}`;
    if (code === 400) {
      return new AppError(`ACE-Step 推理服务拒绝了请求：${message}`, 400, 'UPSTREAM_ERROR', { details: { upstreamCode: code } });
    }
    if (code === 429) {
      return new AppError(`ACE-Step 推理服务繁忙：${message}`, 429, 'UPSTREAM_ERROR', { details: { upstreamCode: code } });
    }
    return new AppError(`ACE-Step 推理服务返回错误：${message}`, 502, 'UPSTREAM_ERROR', { details: { upstreamCode: code } });
  }

  private async readErrorDetail(response: Response): Promise<string> {
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      this.logger.debug({ err: error }, '读取上游错误响应失败');
      return '无法读取错误详情';
    }
    if (text.length === 0) return response.statusText || '无错误详情';

    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.detail === 'string') return record.detail;
        if (Array.isArray(record.detail)) return JSON.stringify(record.detail);
        if (typeof record.error === 'string') return record.error;
      }
    } catch (error) {
      this.logger.debug({ err: error }, '上游错误响应不是 JSON，按纯文本处理');
    }
    return text.slice(0, 500);
  }
}
