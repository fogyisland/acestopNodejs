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

/** 閸掔娀娅庢稉瀛樻閻╊喖缍嶉敍娆?+ 閸氬海顏惃鍕崲閸斺€冲讲閼冲€熺箷閸︺劌鍟撻弬鍥︽閿涘苯鍨规稉宥嗗竴閺冨爼鍣哥拠鏇炲殤濞?*/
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

/** 閸掓稑缂撻幐鍥ф倻濡剝瀚?acestep-api 閻ㄥ嫬鐣弫鏉戠安閻㈩煉绱欓惇鐔风杽鐎广垺鍩涚粩?+ 閻喎鐤勭€涙ê鍋嶉敍灞煎閺冨墎娲拌ぐ鏇氱秴娴?server/ 娑撳绱?*/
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

  const backend = await createBackend({ config, store, logger });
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

/** 閸掓稑缂撴担璺ㄦ暏 C++ 閸氬海顏惃鍕安閻㈩煉绱遍幒銊ф倞鏉╂稓鈻奸悽鍗烆樆闁煉绱欏ù瀣槸闁插瞼娈戝Ο鈩冨珯閺堝秴濮熼敍澶嬪絹娓氭冻绱濋獮鍐插酱娑撳秷绀嬬拹锝嗗鐠?*/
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

  const backend = await createBackend({ config, store, logger });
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

/** 鐠?supertest 閹跺﹤鎼锋惔鏂剧秼閺€鍫曟肠娑?Buffer閿涘牓鐓舵０鎴犵搼娴滃矁绻橀崚璺哄敶鐎圭櫢绱?*/
export function binaryParser(response: Stream, callback: (error: Error | null, body: unknown) => void): void {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => callback(null, Buffer.concat(chunks)));
  response.on('error', (error: Error) => callback(error, null));
}
