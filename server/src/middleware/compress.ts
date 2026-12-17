import { gzipSync, constants as zlibConstants } from 'node:zlib';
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

interface BufferedResponse extends Response {
  _compressBuffered?: boolean;
}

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

/**
 * 轻量 gzip 压缩中间件（不引入额外依赖）。
 *
 * - 只对 JSON / JS / CSS / HTML 等文本响应生效，且体积小于 1KB 时原样输出；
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

    const target = res as BufferedResponse;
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

    const flushCompressed = (callback?: () => void): void => {
      const raw = Buffer.concat(chunks);
      chunks = [];
      if (raw.length < MIN_COMPRESS_BYTES) {
        originalEnd(raw, callback as never);
        return;
      }
      const compressed = gzipSync(raw, { level: zlibConstants.Z_DEFAULT_COMPRESSION });
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', appendVary(res.getHeader('Vary'), 'Accept-Encoding'));
      originalEnd(compressed, callback as never);
    };

    target.write = ((chunk: unknown, encoding?: unknown, callback?: unknown): boolean => {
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

    target.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown): Response => {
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
      flushCompressed(typeof callback === 'function' ? (callback as () => void) : undefined);
      return res;
    }) as Response['end'];

    next();
  };
}
