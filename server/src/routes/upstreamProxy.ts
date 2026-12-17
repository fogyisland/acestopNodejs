import { request } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Router, type Request, type Response } from 'express';
import type { Logger } from 'pino';
import type { InferenceBackend } from '../backends/types.js';
import { AppError } from '../errors.js';

/** 不转发的请求头（由 node:http 自己处理） */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

export interface UpstreamProxyRouterDependencies {
  backend: InferenceBackend;
  logger: Logger;
}

/**
 * 把当前推理服务的接口反向代理到平台自己的端口上。
 *
 * 浏览器本来就只访问平台端口，这里让脚本和第三方工具也只需要一个端口：
 *   http://127.0.0.1:3001/upstream/health
 *   http://127.0.0.1:3001/upstream/v1/models
 *
 * 代理是透明的：请求体与响应体都直接流式转发，二进制音频与 SSE 都不受影响。
 */
export function createUpstreamProxyRouter(dependencies: UpstreamProxyRouterDependencies): Router {
  const router = Router();
  const { backend, logger } = dependencies;

  router.use((req: Request, res: Response, next) => {
    const baseUrl = backend.upstreamBaseUrl;
    if (baseUrl === null) {
      next(new AppError('当前推理后端没有独立的 HTTP 地址，无法代理上游接口', 502, 'UPSTREAM_ERROR'));
      return;
    }

    // /upstream/health → 上游的 /health
    const target = new URL(req.originalUrl.replace(/^\/upstream/, '') || '/', baseUrl);
    target.search = req.originalUrl.includes('?')
      ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1)
      : '';

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (HOP_BY_HOP.has(lower)) continue;
      headers[key] = Array.isArray(value) ? value.join(', ') : value;
    }

    const send = baseUrl.startsWith('https://') ? httpsRequest : request;
    let isClientClosed = false;
    const upstream = send(
      target,
      { method: req.method, headers },
      (upstreamResponse) => {
        res.status(upstreamResponse.statusCode ?? 502);
        for (const [key, value] of Object.entries(upstreamResponse.headers)) {
          if (value === undefined) continue;
          if (HOP_BY_HOP.has(key.toLowerCase())) continue;
          res.setHeader(key, value);
        }
        upstreamResponse.on('error', () => {
          // 上游响应流中断时结束客户端响应，避免挂起
          if (!res.writableEnded) res.end();
        });
        upstreamResponse.pipe(res);
      },
    );

    upstream.on('error', (error: Error) => {
      if (isClientClosed) return;
      logger.warn({ err: error, target: target.pathname }, '代理上游请求失败');
      if (!res.headersSent) {
        res.status(502).json({
          error: { code: 'UPSTREAM_UNAVAILABLE', message: `无法连接推理服务（${baseUrl}）：${error.message}`, details: null },
        });
        return;
      }
      res.end();
    });

    // 客户端提前断开（取消请求/关闭页面）时中止上游流，避免长时间占用连接
    res.on('close', () => {
      if (res.writableFinished) return;
      isClientClosed = true;
      upstream.destroy();
      req.unpipe(upstream);
    });
    req.on('aborted', () => {
      isClientClosed = true;
      upstream.destroy();
    });

    // 请求体直接流式转发（不要提前解析，multipart 与大文件都要原样送达）
    req.pipe(upstream);
  });

  return router;
}
