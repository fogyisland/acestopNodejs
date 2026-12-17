import type { Logger } from 'pino';
import { AppError } from '../errors.js';
import { createTimeoutSignal } from '../utils/http.js';

export interface CloudLlmOptions {
  /** OpenAI 兼容接口的基础地址，例如 https://api.deepseek.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  timeoutMs: number;
  logger: Logger;
  fetchImpl?: typeof fetch;
}

export interface CloudChatOptions {
  temperature?: number;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

/**
 * OpenAI 兼容的对话补全客户端。
 * 只依赖 /chat/completions 这一个接口，因此 OpenAI、DeepSeek、通义千问兼容模式、
 * Kimi、智谱、硅基流动、OpenRouter 以及本地 vLLM / Ollama 都能直接用。
 */
export class CloudLlmClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly temperature: number;
  private readonly timeoutMs: number;
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;

  constructor(options: CloudLlmOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.temperature = options.temperature;
    this.timeoutMs = options.timeoutMs;
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async chat(system: string, user: string, options: CloudChatOptions = {}): Promise<string> {
    const url = new URL(`${this.baseUrl}/chat/completions`);
    const body = {
      model: this.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: options.temperature ?? this.temperature,
    };

    let response: Response;
    const timeout = createTimeoutSignal(this.timeoutMs);
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: timeout.signal,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new AppError(`调用云端模型失败（${this.model}）：${reason}`, 502, 'UPSTREAM_ERROR', { cause: error });
    } finally {
      // 响应头到达后清除定时器，避免默认的不可取消定时器残留
      timeout.cancel();
    }

    if (!response.ok) {
      const detail = await this.readErrorDetail(response);
      throw new AppError(`云端模型返回错误（HTTP ${response.status}）：${detail}`, 502, 'UPSTREAM_ERROR', {
        details: { upstreamStatus: response.status, model: this.model },
      });
    }

    let payload: ChatCompletionResponse;
    try {
      payload = (await response.json()) as ChatCompletionResponse;
    } catch (error) {
      throw new AppError('云端模型返回了无法解析的响应', 502, 'UPSTREAM_ERROR', { cause: error });
    }

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new AppError('云端模型没有返回内容', 502, 'UPSTREAM_ERROR');
    }
    return content;
  }

  private async readErrorDetail(response: Response): Promise<string> {
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      this.logger.debug({ err: error }, '读取云端模型错误响应失败');
      return '无法读取错误详情';
    }
    if (text.length === 0) return '无错误详情';

    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null) {
        const record = parsed as Record<string, unknown>;
        const error = record.error;
        if (typeof error === 'string') return error;
        if (typeof error === 'object' && error !== null) {
          const message = (error as Record<string, unknown>).message;
          if (typeof message === 'string') return message;
        }
        if (typeof record.message === 'string') return record.message;
      }
    } catch (error) {
      this.logger.debug({ err: error }, '云端模型错误响应不是 JSON，按纯文本处理');
    }
    return text.slice(0, 300);
  }
}
