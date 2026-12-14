import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

export interface TimeoutSignal {
  signal: AbortSignal;
  /** 请求结束后调用：清除定时器并解除监听，避免迟到的中止事件影响连接池里复用的连接 */
  cancel: () => void;
}

/**
 * 创建带超时的中止信号。
 * 不使用 AbortSignal.timeout：它的定时器无法取消，会在请求结束后继续存在，
 * 在连接池复用场景下可能中止后续请求正在使用的连接。
 */
export function createTimeoutSignal(timeoutMs: number, external?: AbortSignal): TimeoutSignal {
  const controller = new AbortController();

  const onExternalAbort = (): void => controller.abort(external?.reason);
  if (external !== undefined) {
    if (external.aborted) {
      controller.abort(external.reason);
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  }, timeoutMs);
  timer.unref();

  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

export interface RawRequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: Buffer;
  /** 整个请求（含读取响应体）的最长耗时 */
  timeoutMs: number;
}

/**
 * 不经过 fetch 连接池的单次 HTTP 请求：每次都新建连接，用完即关，超时由调用方完全掌控。
 * 适用于推理服务这类“请求可能跑很久、目标可能还没起来”的场景：
 * 没有 fetch 默认 5 分钟的响应头超时，也不会让探测阶段的失败连接影响正式请求。
 */
export function requestWithoutPool(url: URL, options: RawRequestOptions): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const requestFn = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const headers: Record<string, string> = { ...options.headers };
    if (options.body !== undefined) headers['Content-Length'] = String(options.body.length);

    let isSettled = false;

    const request = requestFn(
      url,
      { method: options.method ?? 'GET', headers, agent: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const body = Buffer.concat(chunks);
          settle(() => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
        });
        response.on('error', (error) => settle(() => reject(error)));
        response.on('close', () => {
          if (!response.complete) settle(() => reject(new Error('连接在响应完成前被关闭')));
        });
      },
    );

    const timer = setTimeout(() => {
      request.destroy(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    }, options.timeoutMs);
    timer.unref();

    const settle = (action: () => void): void => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(timer);
      action();
    };

    request.on('error', (error) => settle(() => reject(error)));
    if (options.body !== undefined) request.write(options.body);
    request.end();
  });
}
