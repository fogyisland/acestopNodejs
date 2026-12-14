import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { AppError } from '../../errors.js';
import { requestWithoutPool, type RawResponse } from '../../utils/http.js';
import type { UploadedAudioFile } from '../types.js';
import {
  aceRequestSchema,
  healthSchema,
  propsSchema,
  type AceRequest,
  type AceServerProps,
} from './aceServerSchemas.js';
import { parseMultipartMixed } from './multipartMixed.js';

export interface CppServerClientOptions {
  baseUrl: string;
  /** 生成请求（语言模型、合成）的超时，通常需要数分钟 */
  timeoutMs: number;
  /** 健康检查、读取配置等轻量请求的超时 */
  healthTimeoutMs: number;
  logger: Logger;
}

export interface SynthOptions {
  wav: boolean;
}

const SERVICE_LABEL = 'C++ 推理服务（ace-server）';
const UNAVAILABLE_HINT = '请确认推理进程已启动，并检查 CPP_SERVER_HOST / CPP_SERVER_PORT 配置。';
const MAX_ERROR_TEXT_LENGTH = 500;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * ace-server 的 HTTP 客户端。
 *
 * 接口是同步的：/lm 生成歌曲蓝图，/synth 合成音频并直接返回音频字节，
 * 合成期间不会发送任何响应头。因此这里统一使用 node:http 的单次连接（不经 fetch 的连接池）：
 * 既没有 fetch 默认 5 分钟的响应头超时，也不会让探测阶段的失败连接影响正式请求。
 */
export class CppServerClient {
  /** 推理服务地址，对外暴露给反向代理使用 */
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly logger: Logger;

  constructor(options: CppServerClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs;
    this.healthTimeoutMs = options.healthTimeoutMs;
    this.logger = options.logger;
  }

  /** 健康检查：服务返回 {"status":"ok"} 时正常，否则抛出错误 */
  async health(timeoutMs: number = this.healthTimeoutMs): Promise<void> {
    const response = await this.send('GET', '/health', {}, timeoutMs);
    const payload = this.parseJson(response, '健康检查');
    const parsed = healthSchema.safeParse(payload);
    if (!parsed.success || parsed.data.status !== 'ok') {
      throw new AppError('C++ 推理服务健康检查未通过', 502, 'UPSTREAM_ERROR');
    }
  }

  /** 服务配置与管线状态：语言模型、合成管线是否加载，以及最大批量等参数 */
  async props(): Promise<AceServerProps> {
    const response = await this.send('GET', '/props', {}, this.healthTimeoutMs);
    const parsed = propsSchema.safeParse(this.parseJson(response, '服务配置'));
    if (!parsed.success) {
      this.logger.warn({ issues: parsed.error.issues.slice(0, 5) }, 'ace-server 的 /props 响应结构与预期不符');
      throw new AppError('C++ 推理服务返回的配置结构与预期不符', 502, 'UPSTREAM_ERROR');
    }
    return parsed.data;
  }

  /** 语言模型：根据描述补全歌词、元数据并生成音频编码；batch_size 决定返回条数 */
  async runLm(request: AceRequest): Promise<AceRequest[]> {
    const response = await this.send('POST', '/lm', { headers: JSON_HEADERS, body: this.toJsonBody(request) }, this.timeoutMs);
    const payload = this.parseJson(response, '语言模型生成');
    if (!Array.isArray(payload) || payload.length === 0) {
      throw new AppError('C++ 推理服务的语言模型没有返回结果', 502, 'UPSTREAM_ERROR');
    }

    return payload.map((item) => {
      const parsed = aceRequestSchema.safeParse(item);
      if (!parsed.success) {
        this.logger.warn({ issues: parsed.error.issues.slice(0, 5) }, 'ace-server 的 /lm 响应结构与预期不符');
        throw new AppError('C++ 推理服务的语言模型返回了无法识别的结果', 502, 'UPSTREAM_ERROR');
      }
      return parsed.data;
    });
  }

  /** 合成：纯文本模式（文生音乐），一次可提交多条请求 */
  async runSynth(requests: AceRequest[], options: SynthOptions): Promise<Buffer[]> {
    const response = await this.send(
      'POST',
      options.wav ? '/synth?wav=1' : '/synth',
      { headers: JSON_HEADERS, body: this.toJsonBody(requests) },
      this.timeoutMs,
    );
    return this.readAudioParts(response);
  }

  /** 合成：带源音频（翻唱 / 重绘 / 叠加音轨），只支持单条请求 */
  async runSynthWithAudio(request: AceRequest, audio: UploadedAudioFile, options: SynthOptions): Promise<Buffer[]> {
    const { body, contentType } = this.buildMultipartBody(request, audio);
    const response = await this.send(
      'POST',
      options.wav ? '/synth?wav=1' : '/synth',
      { headers: { 'Content-Type': contentType }, body },
      this.timeoutMs,
    );
    return this.readAudioParts(response);
  }

  private toJsonBody(value: unknown): Buffer {
    return Buffer.from(JSON.stringify(value), 'utf8');
  }

  /** 手工拼装 multipart/form-data：request 部分是 JSON，audio 部分是原始文件字节 */
  private buildMultipartBody(request: AceRequest, audio: UploadedAudioFile): { body: Buffer; contentType: string } {
    const boundary = `----acestep-${randomUUID()}`;
    const fileName = audio.originalName.replace(/["\r\n]/g, '_');
    const chunks: Buffer[] = [
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="request"\r\n\r\n${JSON.stringify(request)}\r\n`,
        'utf8',
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="${fileName}"\r\n` +
          `Content-Type: ${audio.mimeType}\r\n\r\n`,
        'utf8',
      ),
      audio.buffer,
      Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
    ];
    return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    init: { headers?: Record<string, string>; body?: Buffer },
    timeoutMs: number,
  ): Promise<RawResponse> {
    let response: RawResponse;
    try {
      response = await requestWithoutPool(new URL(`${this.baseUrl}${path}`), {
        method,
        headers: init.headers,
        body: init.body,
        timeoutMs,
      });
    } catch (error) {
      throw this.toTransportError(error, timeoutMs);
    }

    if (response.status < 200 || response.status >= 300) {
      throw this.toHttpError(response.status, this.readErrorDetail(response));
    }
    return response;
  }

  private parseJson(response: RawResponse, label: string): unknown {
    try {
      return JSON.parse(response.body.toString('utf8'));
    } catch (error) {
      throw new AppError(`C++ 推理服务返回了无法解析的${label}响应`, 502, 'UPSTREAM_ERROR', { cause: error });
    }
  }

  private readAudioParts(response: RawResponse): Buffer[] {
    const contentType = String(response.headers['content-type'] ?? '');

    if (contentType.toLowerCase().includes('multipart/mixed')) {
      const parts = parseMultipartMixed(response.body, contentType);
      if (parts.length === 0) {
        throw new AppError('C++ 推理服务返回的批量结果为空', 502, 'UPSTREAM_ERROR');
      }
      return parts;
    }

    if (response.body.length === 0) {
      throw new AppError('C++ 推理服务返回了空的音频', 502, 'UPSTREAM_ERROR');
    }
    return [response.body];
  }

  private toTransportError(error: unknown, timeoutMs: number): AppError {
    if (error instanceof AppError) return error;

    const errorName = error instanceof Error ? error.name : '';
    if (errorName === 'TimeoutError' || errorName === 'AbortError') {
      return new AppError(
        `C++ 推理服务在 ${timeoutMs} 毫秒内没有响应（${this.baseUrl}）`,
        504,
        'UPSTREAM_TIMEOUT',
        { cause: error },
      );
    }
    return AppError.upstreamUnavailable(this.baseUrl, error, { serviceLabel: SERVICE_LABEL, hint: UNAVAILABLE_HINT });
  }

  private toHttpError(status: number, detail: string): AppError {
    if (status === 400) {
      return new AppError(`C++ 推理服务拒绝了请求：${detail}`, 400, 'UPSTREAM_ERROR', {
        details: { upstreamStatus: status },
      });
    }
    if (status === 501) {
      return new AppError(`C++ 推理服务未加载所需管线：${detail}`, 503, 'UPSTREAM_ERROR', {
        details: { upstreamStatus: status, pipelineMissing: true },
      });
    }
    if (status === 503) {
      return new AppError('C++ 推理服务正忙（GPU 被其他请求占用），请稍后重试', 503, 'UPSTREAM_ERROR', {
        details: { upstreamStatus: status, busy: true },
      });
    }
    return new AppError(`C++ 推理服务返回错误（HTTP ${status}）：${detail}`, 502, 'UPSTREAM_ERROR', {
      details: { upstreamStatus: status },
    });
  }

  private readErrorDetail(response: RawResponse): string {
    const text = response.body.toString('utf8');
    if (text.length === 0) return '无错误详情';

    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        if (typeof record.error === 'string') return record.error;
      }
    } catch (error) {
      this.logger.debug({ err: error }, 'C++ 推理服务错误响应不是 JSON，按纯文本处理');
    }
    return text.slice(0, MAX_ERROR_TEXT_LENGTH);
  }
}
