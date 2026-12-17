import { gzip, constants as zlibConstants } from 'node:zlib';
import type { RequestHandler, Response } from 'express';

const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_TYPES = new Set([
  'application/json',
  'application/javascript',
  'text/css',
  'text/html',
  'text/plain',
  'text/xml',
  'image/svg+xml',
]);

function isCompressibleType(contentType: string): boolean {
  const normalized = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return COMPRESSIBLE_TYPES.has(normalized);
}

function appendVary(current: unknown, value: string): string {
  if (typeof current !== 'string' || current.trim().length === 0) return value;
  const parts = current.split(',').map((part) => part.trim().toLowerCase());
  if (parts.includes(value.toLowerCase())) return current;
  return `${current}, ${value}`;
}

function toBuffer(chunk: unknown, encoding: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  return Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
}

/** 异步 gzip：不阻塞事件循环（大 JSON 响应压缩期间其它请求仍可处理） */
function gzipAsync(raw: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    gzip(raw, { level: zlibConstants.Z_DEFAULT_COMPRESSION }, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

/**
 * 轻量 gzip 压缩中间件（不引入额外依赖）。
 *
 * - 只对 JSON / JS / CSS / HTML 等文本响应生效，且体积小于 1KB 时原样输出；
 * - 压缩使用异步 gzip，避免同步压缩在大响应时阻塞事件循环；
 * - 音频流（audio/*）与 multipart 不命中类型白名单，直接透传，不做无意义编码；
 * - 上游反向代理路由应放在本中间件之前，保持流式透传。
 */
export function compression(): RequestHandler {
  return (req, res, next) => {
    const acceptEncoding = req.headers['accept-encoding'];
    if (typeof acceptEncoding !== 'string' || !/\bgzip\b/i.test(acceptEncoding)) {
      next();
      return;
    }

    const originalWrite = res.write.bind(res);
    const originalEnd = res.end.bind(res);
    let chunks: Buffer[] = [];
    let decided = false;
    let buffering = false;

    const shouldBuffer = (): boolean => {
      if (decided) return buffering;
      decided = true;
      const status = res.statusCode;
      const contentType = String(res.getHeader('Content-Type') ?? '');
      const alreadyEncoded = res.getHeader('Content-Encoding') !== undefined;
      buffering =
        !alreadyEncoded &&
        status >= 200 &&
        status !== 204 &&
        status !== 304 &&
        isCompressibleType(contentType);
      return buffering;
    };

    const flushCompressed = (raw: Buffer, callback?: (error?: Error | null) => void): void => {
      if (raw.length < MIN_COMPRESS_BYTES) {
        originalEnd(raw, callback as never);
        return;
      }
      void gzipAsync(raw)
        .then((compressed) => {
          res.removeHeader('Content-Length');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', appendVary(res.getHeader('Vary'), 'Accept-Encoding'));
          originalEnd(compressed, callback as never);
        })
        .catch((error: unknown) => {
          // 压缩失败时退化为原样输出，保证响应仍能送达
          res.removeHeader('Content-Encoding');
          originalEnd(raw, callback as never);
          void error;
        });
    };

    res.write = ((chunk: unknown, encoding?: unknown, callback?: unknown): boolean => {
      if (typeof encoding === 'function') {
        callback = encoding;
        encoding = undefined;
      }
      if (chunk === undefined || chunk === null) {
        originalWrite(chunk as never, encoding as never, callback as never);
        return true;
      }
      if (!shouldBuffer()) {
        return originalWrite(chunk as never, encoding as never, callback as never);
      }
      chunks.push(toBuffer(chunk, encoding));
      if (typeof callback === 'function') (callback as () => void)();
      return true;
    }) as Response['write'];

    res.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown): Response => {
      if (typeof chunk === 'function') {
        callback = chunk;
        chunk = undefined;
      } else if (typeof encoding === 'function') {
        callback = encoding;
        encoding = undefined;
      }

      if (!shouldBuffer()) {
        return originalEnd(chunk as never, encoding as never, callback as never);
      }
      // 响应头已经发出（例如流式 write 之后才 end），不能再补 Content-Encoding，原样结束
      if (res.headersSent) {
        return originalEnd(chunk as never, encoding as never, callback as never);
      }
      if (chunk !== undefined && chunk !== null) {
        chunks.push(toBuffer(chunk, encoding));
      }
      const raw = Buffer.concat(chunks);
      chunks = [];
      flushCompressed(raw, typeof callback === 'function' ? (callback as (error?: Error | null) => void) : undefined);
      return res;
    }) as Response['end'];

    next();
  };
}
