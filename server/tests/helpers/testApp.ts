import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Stream } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import pino from 'pino';
import { createApp } from '../../src/app.js';
import { createBackend, createBackendFactories } from '../../src/backends/index.js';
import type { InferenceBackend } from '../../src/backends/types.js';
import { SwitchableBackend } from '../../src/backends/switchableBackend.js';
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
  switchable: SwitchableBackend;
  dataDir: string;
  cleanup: () => Promise<void>;
}

export const testServerRoot = serverRoot;

/** 鍒犻櫎涓存椂鐩綍锛欳++ 鍚庣鐨勪换鍔″彲鑳借繕鍦ㄥ啓鏂囦欢锛屽垹涓嶆帀鏃堕噸璇曞嚑娆?*/
async function removeDataDir(dataDir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(dataDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

export async function createDataDir(): Promise<string> {
  return mkdtemp(join(serverRoot, '.test-tmp-'));
}

export async function createStore(dataDir: string, historyLimit: number): Promise<TaskStore> {
  const logger = pino({ level: 'silent' });
  const store = new TaskStore({ filePath: join(dataDir, 'tasks.json'), limit: historyLimit, logger });
  await store.init();
  return store;
}

/** 鍒涘缓鎸囧悜妯℃嫙 acestep-api 鐨勫畬鏁村簲鐢紙鐪熷疄瀹㈡埛绔?+ 鐪熷疄瀛樺偍锛屼复鏃剁洰褰曚綅浜?server/ 涓嬶級 */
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
  const switchable = new SwitchableBackend({
    initial: backend,
    factories: createBackendFactories(config, store, logger),
    logger,
  });
  const app = createApp({ config, logger, backend: switchable, switchable, store });

  return {
    app,
    store,
    backend,
    switchable,
    dataDir,
    cleanup: async () => {
      await store.flush();
      await backend.close();
      await removeDataDir(dataDir);
    },
  };
}

/** 鍒涘缓浣跨敤 C++ 鍚庣鐨勫簲鐢紱鎺ㄧ悊杩涚▼鐢卞閮紙娴嬭瘯閲岀殑妯℃嫙鏈嶅姟锛夋彁渚涳紝骞冲彴涓嶈礋璐ｆ媺璧?*/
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
  const switchable = new SwitchableBackend({
    initial: backend,
    factories: createBackendFactories(config, store, logger),
    logger,
  });
  const app = createApp({ config, logger, backend: switchable, switchable, store });

  return {
    app,
    store,
    backend,
    switchable,
    dataDir,
    cleanup: async () => {
      await store.flush();
      await backend.close();
      await removeDataDir(dataDir);
    },
  };
}

/** 璁?supertest 鎶婂搷搴斾綋鏀堕泦涓?Buffer锛堥煶棰戠瓑浜岃繘鍒跺唴瀹癸級 */
export function binaryParser(response: Stream, callback: (error: Error | null, body: unknown) => void): void {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => callback(null, Buffer.concat(chunks)));
  response.on('error', (error: Error) => callback(error, null));
}
