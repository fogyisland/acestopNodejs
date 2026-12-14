import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Logger } from 'pino';
import { AceStepClient } from '../clients/acestepClient.js';
import type { AppConfig, CppBackendConfig } from '../config.js';
import type { TaskStore } from '../store/taskStore.js';
import { CppBackend } from './cpp/cppBackend.js';
import { CppServerClient } from './cpp/cppServerClient.js';
import { CppServerManager, type CppServerCommand } from './cpp/cppServerManager.js';
import { PythonBackend } from './pythonBackend.js';
import { PythonServiceManager } from './pythonServiceManager.js';
import type { InferenceBackend } from './types.js';
import { findFreePort, isPortFree } from '../utils/ports.js';

const CPP_HEALTH_TIMEOUT_MS = 5_000;

export interface BackendDependencies {
  config: AppConfig;
  store: TaskStore;
  logger: Logger;
}

/** 根据配置拼出 ace-server 的启动参数 */
export function buildCppServerCommand(cpp: CppBackendConfig): CppServerCommand {
  const args: string[] = [
    '--host',
    cpp.host,
    '--port',
    String(cpp.port),
    '--max-batch',
    String(cpp.maxBatch),
    '--mp3-bitrate',
    String(cpp.mp3Bitrate),
    '--sleep',
    String(cpp.sleepSeconds),
  ];

  if (cpp.lmModel !== null) args.push('--lm', cpp.lmModel);
  if (cpp.lmMaxSeq !== null) args.push('--max-seq', String(cpp.lmMaxSeq));
  if (cpp.embeddingModel !== null) args.push('--embedding', cpp.embeddingModel);
  if (cpp.ditModel !== null) args.push('--dit', cpp.ditModel);
  if (cpp.vaeModel !== null) args.push('--vae', cpp.vaeModel);
  if (cpp.vaeChunk !== null) args.push('--vae-chunk', String(cpp.vaeChunk));
  if (cpp.vaeOverlap !== null) args.push('--vae-overlap', String(cpp.vaeOverlap));
  args.push(...cpp.extraArgs);

  return {
    command: cpp.serverBin ?? '',
    args,
    cwd: cpp.serverBin === null ? undefined : dirname(cpp.serverBin),
  };
}

/** 启动前检查可执行文件与模型文件是否存在，缺失时立刻报错而不是等到第一次生成 */
function assertCppFilesExist(cpp: CppBackendConfig): void {
  const missing: string[] = [];

  if (cpp.serverBin === null || !existsSync(cpp.serverBin)) {
    missing.push(`可执行文件 ${cpp.serverBin ?? '(未配置)'}`);
  }

  const models: Array<[string, string | null]> = [
    ['CPP_LM_MODEL', cpp.lmModel],
    ['CPP_EMBEDDING_MODEL', cpp.embeddingModel],
    ['CPP_DIT_MODEL', cpp.ditModel],
    ['CPP_VAE_MODEL', cpp.vaeModel],
  ];
  for (const [name, model] of models) {
    if (model !== null && !existsSync(model)) {
      missing.push(`${name} 指向的文件 ${model}`);
    }
  }

  if (missing.length > 0) {
    throw new Error(`C++ 推理后端配置无效，以下文件不存在：${missing.join('；')}`);
  }
}

function createCppBackend(config: AppConfig, store: TaskStore, logger: Logger): CppBackend {
  const cpp = config.cpp;
  if (cpp.autoStart) assertCppFilesExist(cpp);

  const client = new CppServerClient({
    baseUrl: cpp.baseUrl,
    timeoutMs: cpp.requestTimeoutMs,
    healthTimeoutMs: CPP_HEALTH_TIMEOUT_MS,
    logger,
  });

  const manager = cpp.autoStart
    ? new CppServerManager({
        command: buildCppServerCommand(cpp),
        address: { host: cpp.host, port: cpp.port },
        waitForHealth: () => client.health(),
        startupTimeoutMs: cpp.startupTimeoutMs,
        logger,
      })
    : null;

  return new CppBackend({
    client,
    manager,
    store,
    logger,
    audioDir: join(config.dataDir, 'audio'),
    tempDir: join(config.dataDir, 'tmp'),
    maxQueueSize: cpp.queueMaxSize,
  });
}

/** 推理服务是否已经在运行且健康 */
async function isInferenceServiceHealthy(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** 按配置创建 Python 后端：调用官方 acestep-api，可选由平台托管进程 */
export async function createPythonBackend(
  config: AppConfig,
  store: TaskStore,
  logger: Logger,
): Promise<PythonBackend> {
  const managed = config.pythonManaged;
  const client = new AceStepClient({
    baseUrl: config.acestep.baseUrl,
    apiKey: config.acestep.apiKey,
    timeoutMs: config.acestep.timeoutMs,
    audioTimeoutMs: config.acestep.audioTimeoutMs,
    logger,
  });

  if (!managed.managed) {
    return new PythonBackend({ client, store, logger, manager: null });
  }

  // 已经有健康的推理服务在跑就直接复用，不再拉起第二个：
  // 多开平台实例时避免重复起服务、重复占显存。
  if (await isInferenceServiceHealthy(config.acestep.baseUrl)) {
    logger.info(
      { baseUrl: config.acestep.baseUrl },
      '检测到已在运行的推理服务，直接复用（不由本平台托管）',
    );
    return new PythonBackend({ client, store, logger, manager: null });
  }

  // 托管模式：平台自己决定推理服务监听哪个端口，配置里的端口被占用时自动换一个
  const configuredUrl = new URL(config.acestep.baseUrl);
  const configuredPort = Number(configuredUrl.port || '8001');
  let effectivePort = configuredPort;
  if (!(await isPortFree(configuredPort, configuredUrl.hostname || '127.0.0.1'))) {
    effectivePort = await findFreePort(configuredPort + 1, configuredUrl.hostname || '127.0.0.1');
    logger.warn(
      { configuredPort, effectivePort },
      '配置的推理服务端口已被占用，平台改用空闲端口启动推理服务',
    );
  }

  const manager = new PythonServiceManager({
    command: managed.command,
    args: managed.args,
    cwd: managed.workDir,
    waitForHealth: async () => {
      try {
        await client.health({ timeoutMs: 2_000 });
        return true;
      } catch {
        return false;
      }
    },
    readyTimeoutMs: managed.readyTimeoutMs,
    logger,
    env: {
      ACESTEP_API_PORT: String(effectivePort),
      ACESTEP_API_HOST: configuredUrl.hostname || '127.0.0.1',
      // 装依赖时用的是项目内的 uv 缓存，托管启动也用同一个：
      // 离线机器上 uv 不需要再去默认缓存目录找包
      ...(managed.uv.cacheDir ? { UV_CACHE_DIR: managed.uv.cacheDir } : {}),
      // 只用 uv 托管的 Python（项目内那份 portable Python），不碰系统 Python
      ...(managed.uv.pythonInstallDir ? { UV_PYTHON_INSTALL_DIR: managed.uv.pythonInstallDir } : {}),
      ...(managed.uv.preference ? { UV_PYTHON_PREFERENCE: managed.uv.preference } : {}),
    },
  });

  // 端口变了就换一个客户端指向新地址
  const effectiveClient =
    effectivePort === configuredPort
      ? client
      : new AceStepClient({
          baseUrl: `http://${configuredUrl.hostname || '127.0.0.1'}:${effectivePort}`,
          apiKey: config.acestep.apiKey,
          timeoutMs: config.acestep.timeoutMs,
          audioTimeoutMs: config.acestep.audioTimeoutMs,
          logger,
        });

  return new PythonBackend({ client: effectiveClient, store, logger, manager });
}

/** 两种后端的工厂，切换后端时按需重新创建 */
export function createBackendFactories(
  config: AppConfig,
  store: TaskStore,
  logger: Logger,
): Record<'python' | 'cpp', () => Promise<InferenceBackend>> {
  return {
    python: () => createPythonBackend(config, store, logger),
    cpp: async () => createCppBackend(config, store, logger),
  };
}

/** 按配置创建推理后端：python 调用官方 acestep-api，cpp 由 Node 拉起并管理 ace-server */
export async function createBackend({ config, store, logger }: BackendDependencies): Promise<InferenceBackend> {
  if (config.inference.backend === 'cpp') {
    return createCppBackend(config, store, logger);
  }
  return createPythonBackend(config, store, logger);
}
