import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import type { Logger } from 'pino';
import type { InferenceBackend } from '../backends/types.js';
import { AppError } from '../errors.js';
import { parseWith } from '../middleware/validate.js';
import { audioIdParamSchema, audioQuerySchema } from '../schemas/taskSchemas.js';
import type { TaskStore } from '../store/taskStore.js';

const FORWARDED_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
] as const;

export interface AudioRouterDependencies {
  backend: InferenceBackend;
  store: TaskStore;
  logger: Logger;
}

const FORBIDDEN_FILENAME_CHARS = '\\/:*?"<>|';

/** 去掉路径分隔符、Windows 保留字符和控制字符，避免下载文件名越界或破坏响应头 */
function sanitizeFilename(value: string): string {
  let result = '';
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    const isControl = codePoint < 0x20;
    result += isControl || FORBIDDEN_FILENAME_CHARS.includes(char) ? '_' : char;
  }
  return result.trim();
}

function buildDownloadFilename(requested: string | undefined, audioPath: string): string {
  const extension = extname(audioPath).toLowerCase() || '.mp3';
  const fallback = `acestep-take${extension}`;
  if (requested === undefined) return fallback;

  const sanitized = sanitizeFilename(requested);
  return sanitized.length > 0 ? sanitized : fallback;
}

function buildContentDisposition(filename: string): string {
  const asciiName = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** 本机是否还留着这份音频（C++ 后端生成的音频存在 data 目录里） */
function findLocalAudio(audioPath: string): string | null {
  if (!existsSync(audioPath)) return null;
  try {
    return statSync(audioPath).isFile() ? audioPath : null;
  } catch {
    return null;
  }
}

/** 直接读本机文件，支持 Range（拖动播放要用） */
async function streamLocalAudio(
  filePath: string,
  range: string | undefined,
  res: Parameters<Parameters<Router['get']>[1]>[1],
): Promise<void> {
  const size = statSync(filePath).size;
  const contentType = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';

  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');

  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (match === null || match === undefined) {
    res.status(200);
    res.setHeader('Content-Length', String(size));
    await pipeline(createReadStream(filePath), res);
    return;
  }

  const start = match[1] === '' ? 0 : Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= size) {
    res.status(416);
    res.setHeader('Content-Range', `bytes */${size}`);
    res.end();
    return;
  }

  res.status(206);
  res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  res.setHeader('Content-Length', String(end - start + 1));
  await pipeline(createReadStream(filePath, { start, end }), res);
}

const MIME_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
};

/**
 * 音频代理：浏览器只访问平台自己的 `/api/audio/:audioId`，
 * 平台用本地保存的路径向推理后端取文件，并透传 Range 以支持拖动播放。
 *
 * 切换推理后端后，历史音频可能来自另一个后端：
 * C++ 后端的音频就在本机 data 目录里，直接读本地文件即可；
 * Python 后端的音频在推理服务上，走上游代理。
 */
export function createAudioRouter(dependencies: AudioRouterDependencies): Router {
  const router = Router();
  const { backend, store, logger } = dependencies;

  router.get('/:audioId', async (req, res) => {
    const { audioId } = parseWith(audioIdParamSchema, req.params, '音频 ID 校验失败');
    const { download, filename } = parseWith(audioQuerySchema, req.query, '音频请求参数校验失败');

    const audioPath = store.getAudioPath(audioId);
    if (audioPath === undefined) {
      throw AppError.notFound('音频不存在或已从历史中删除');
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abortController.abort();
    });

    const localFile = findLocalAudio(audioPath);
    if (localFile !== null) {
      await streamLocalAudio(localFile, req.headers.range, res);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      if (download === '1' || download === 'true') {
        res.setHeader('Content-Disposition', buildContentDisposition(buildDownloadFilename(filename, audioPath)));
      }
      return;
    }

    const upstream = await backend.fetchAudio(audioPath, {
      range: req.headers.range,
      signal: abortController.signal,
    });

    res.status(upstream.status);
    for (const header of FORWARDED_HEADERS) {
      const value = upstream.headers.get(header);
      if (value !== null) res.setHeader(header, value);
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (download === '1' || download === 'true') {
      res.setHeader('Content-Disposition', buildContentDisposition(buildDownloadFilename(filename, audioPath)));
    }

    if (upstream.body === null) {
      res.end();
      return;
    }

    try {
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch (error) {
      if (abortController.signal.aborted) {
        logger.debug({ audioId }, '客户端中断了音频传输');
        return;
      }
      throw error;
    }
  });

  return router;
}
