import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Stream } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import pino from 'pino';
import { createApp } from '../../src/app.js';
import { createBackend } from '../../src/backends/index.js';
import type { InferenceBackend } from '../../src/backends/types.js';
import { loadConfig } from '../../src/config.js';
import { TaskStore } from '../../src/store/taskStore.js';

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface TestContextOptions {
  baseUrl: string;
  apiKey?: string;
  historyLimit?: number;
  maxUploadMb?: number;
  timeoutMs?: number;
  dataDir?: string;
  cloud?: { baseUrl: string; apiKey: string; model: string };
}

export interface CppTestContextOptions {
  port: number;
  requestTimeoutMs?: number;
  queueMaxSize?: number;
  historyLimit?: number;
  maxUploadMb?: number;
  dataDir?: string;
  cloud?: { baseUrl: string; apiKey: string; model: string };
}

export interface TestContext {
  app: Express;
  store: TaskStore;
  backend: InferenceBackend;
  dataDir: string;
  cleanup: () => Promise<void>;
}

export const testServerRoot = serverRoot;

export async function createDataDir(): Promise<string> {
  return mkdtemp(join(serverRoot, '.test-tmp-'));
}

export async function createStore(dataDir: string, historyLimit: number): Promise<TaskStore> {
  const logger = pino({ level: 'silent' });
  const store = new TaskStore({ filePath: join(dataDir, 'tasks.json'), limit: historyLimit, logger });
  await store.init();
  return store;
}

/** 创建指向模拟 acestep-api 的完整应用（真实客户端 + 真实存储，临时目录位于 server/ 下） */
export async function createTestContext(options: TestContextOptions): Promise<TestContext> {
  const dataDir = options.dataDir ?? (await createDataDir());
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    ACESTEP_BASE_URL: options.baseUrl,
    ACESTEP_API_KEY: options.apiKey ?? '',
    ACESTEP_TIMEOUT_MS: String(options.timeoutMs ?? 5_000),
    ACESTEP_AUDIO_TIMEOUT_MS: String(options.timeoutMs ?? 5_000),
    DATA_DIR: dataDir,
    HISTORY_LIMIT: String(options.historyLimit ?? 50),
    MAX_UPLOAD_MB: String(options.maxUploadMb ?? 1),
    ...(options.cloud === undefined
      ? {}
      : {
          CLOUD_LLM_BASE_URL: options.cloud.baseUrl,
          CLOUD_LLM_API_KEY: options.cloud.apiKey,
          CLOUD_LLM_MODEL: options.cloud.model,
        }),
  });

  const logger = pino({ level: 'silent' });
  const store = new TaskStore({ filePath: join(config.dataDir, 'tasks.json'), limit: config.historyLimit, logger });
  await store.init();

  const backend = createBackend({ config, store, logger });
  await backend.start();
  const app = createApp({ config, logger, backend, store });

  return {
    app,
    store,
    backend,
    dataDir,
    cleanup: async () => {
      await store.flush();
      await backend.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/** 创建使用 C++ 后端的应用；推理进程由外部（测试里的模拟服务）提供，平台不负责拉起 */
export async function createCppTestContext(options: CppTestContextOptions): Promise<TestContext> {
  const dataDir = options.dataDir ?? (await createDataDir());
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    INFERENCE_BACKEND: 'cpp',
    CPP_AUTO_START: 'false',
    CPP_SERVER_PORT: String(options.port),
    CPP_REQUEST_TIMEOUT_MS: String(options.requestTimeoutMs ?? 5_000),
    CPP_QUEUE_MAXSIZE: String(options.queueMaxSize ?? 4),
    DATA_DIR: dataDir,
    HISTORY_LIMIT: String(options.historyLimit ?? 50),
    MAX_UPLOAD_MB: String(options.maxUploadMb ?? 1),
    ...(options.cloud === undefined
      ? {}
      : {
          CLOUD_LLM_BASE_URL: options.cloud.baseUrl,
          CLOUD_LLM_API_KEY: options.cloud.apiKey,
          CLOUD_LLM_MODEL: options.cloud.model,
        }),
  });

  const logger = pino({ level: 'silent' });
  const store = new TaskStore({ filePath: join(config.dataDir, 'tasks.json'), limit: config.historyLimit, logger });
  await store.init();

  const backend = createBackend({ config, store, logger });
  await backend.start();
  const app = createApp({ config, logger, backend, store });

  return {
    app,
    store,
    backend,
    dataDir,
    cleanup: async () => {
      await store.flush();
      await backend.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/** 让 supertest 把响应体收集为 Buffer（音频等二进制内容） */
export function binaryParser(response: Stream, callback: (error: Error | null, body: unknown) => void): void {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => callback(null, Buffer.concat(chunks)));
  response.on('error', (error: Error) => callback(error, null));
}
