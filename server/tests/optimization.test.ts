import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import pino from 'pino';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { compression } from '../src/middleware/compress.js';
import { loadConfig } from '../src/config.js';
import { TaskStore } from '../src/store/taskStore.js';
import type { StoredTask } from '../src/types/task.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('音频条件请求', () => {
  it('本地音频返回 ETag 与 Last-Modified，条件匹配时返回 304', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'acestep-audio-cond-'));
    tempDirs.push(dataDir);
    const audioPath = join(dataDir, 'take.mp3');
    await writeFile(audioPath, Buffer.from('0123456789'));

    const config = loadConfig({
      DATA_DIR: dataDir,
      ACESTEP_BASE_URL: 'http://127.0.0.1:1',
      HISTORY_LIMIT: '10',
      ACESTEP_TIMEOUT_MS: '1000',
      ACESTEP_AUDIO_TIMEOUT_MS: '1000',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
    });
    const logger = pino({ level: 'silent' });
    const store = new TaskStore({ filePath: join(dataDir, 'tasks.json'), limit: 10, logger });
    await store.init();
    const task: StoredTask = {
      taskId: 'cond-task',
      createdAt: 1_000,
      updatedAt: 1_000,
      status: 'succeeded',
      queuePosition: null,
      stage: null,
      progress: null,
      request: {
        taskType: 'text2music',
        prompt: 'cond',
        lyrics: '',
        sampleQuery: '',
        model: '',
        thinking: false,
        batchSize: null,
        audioDuration: null,
        audioFormat: 'mp3',
        hasReferenceAudio: false,
        hasSrcAudio: false,
      },
      outputs: [
        {
          index: 0,
          audioId: 'cond-audio',
          audioPath,
          status: 1,
          createTime: 1,
          prompt: '',
          lyrics: '',
          metas: { bpm: null, duration: null, genres: '', keyScale: '', timeSignature: '' },
          generationInfo: '',
          seedValue: '',
          lmModel: '',
          ditModel: '',
        },
      ],
      error: null,
    };
    await store.save(task);
    const app = createApp({
      config,
      logger,
      backend: {
        kind: 'python',
        upstreamBaseUrl: 'http://127.0.0.1:1',
        start: async () => {},
        checkHealth: async () => ({
          reachable: false,
          backend: 'python',
          error: { code: 'UPSTREAM_UNAVAILABLE', message: 'x' },
          address: null,
        }),
        close: async () => {},
      } as never,
      store,
    });

    const first = await request(app).get('/api/audio/cond-audio').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(first.status).toBe(200);
    const etag = first.headers.etag as string;
    const lastModified = first.headers['last-modified'] as string;
    expect(etag).toBeTruthy();
    expect(lastModified).toBeTruthy();

    const notModified = await request(app).get('/api/audio/cond-audio').set('If-None-Match', etag);
    expect(notModified.status).toBe(304);

    const byDate = await request(app).get('/api/audio/cond-audio').set('If-Modified-Since', lastModified);
    expect(byDate.status).toBe(304);

    const head = await request(app).head('/api/audio/cond-audio');
    expect(head.status).toBe(200);
    expect(head.headers['accept-ranges']).toBe('bytes');

    // 后缀 Range：bytes=-3 返回最后 3 个字节
    const suffix = await request(app).get('/api/audio/cond-audio').set('Range', 'bytes=-3').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(suffix.status).toBe(206);
    expect(suffix.headers['content-range']).toBe('bytes 7-9/10');
  });
});

describe('compression 中间件', () => {
  it('大 JSON 响应启用 gzip 压缩且可正常解压', async () => {
    const app = express();
    app.use(compression());
    app.get('/big', (_req, res) => {
      res.json({ items: Array.from({ length: 200 }, (_, index) => ({ index, text: '这是一段足够长的测试文本内容'.repeat(3) })) });
    });
    app.get('/small', (_req, res) => {
      res.json({ ok: true });
    });

    const big = await request(app).get('/big').set('Accept-Encoding', 'gzip').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(big.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(big.body.toString('utf8') as string).items.length).toBe(200);

    const small = await request(app).get('/small').set('Accept-Encoding', 'gzip');
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(small.body.ok).toBe(true);
  });
});

describe('Python 托管默认参数', () => {
  it('默认 PYTHON_ARGS 使用 --no-sync，避免启动时联网重解析依赖', () => {
    const config = loadConfig({ NODE_ENV: 'test' });
    expect(config.pythonManaged.args).toEqual(['run', '--no-sync', 'acestep-api']);
  });
});
