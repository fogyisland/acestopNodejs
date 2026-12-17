import { join } from 'node:path';
import type { Server } from 'node:http';
import { createApp } from './app.js';
import { createBackend, createBackendFactories } from './backends/index.js';
import { SwitchableBackend } from './backends/switchableBackend.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { CloudSettingsStore } from './services/cloudSettings.js';
import { TaskStore } from './store/taskStore.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;
const STARTUP_HEALTH_TIMEOUT_MS = 5_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  const store = new TaskStore({
    filePath: join(config.dataDir, 'tasks.json'),
    limit: config.historyLimit,
    logger,
  });
  await store.init();

  // 界面上保存的云端模型配置优先于环境变量
  const cloudSettings = new CloudSettingsStore({
    filePath: join(config.dataDir, 'cloud-llm.json'),
    defaults: {
      baseUrl: config.cloud.baseUrl,
      apiKey: config.cloud.apiKey,
      model: config.cloud.model,
      temperature: config.cloud.temperature,
      timeoutMs: config.cloud.timeoutMs,
    },
    logger,
  });
  await cloudSettings.init();

  const backend = await createBackend({ config, store, logger });
  try {
    await backend.start();
  } catch (error: unknown) {
    // 推理服务没起来不该让整个平台挂掉：界面还能打开，
    // 服务面板会显示具体原因（缺环境、端口占用等）。
    logger.error(
      { reason: error instanceof Error ? error.message : String(error) },
      '推理服务启动失败，平台以降级模式继续运行',
    );
  }

  // 可切换后端：界面可以在 python 与 cpp 之间切换，切换时只保留一个后端占用显存
  const switchable = new SwitchableBackend({
    initial: backend,
    factories: createBackendFactories(config, store, logger),
    logger,
  });

  const app = createApp({ config, logger, backend: switchable, switchable, store, cloudSettings });
  const server: Server = app.listen(config.port, config.host, () => {
    logger.info(
      {
        host: config.host,
        port: config.port,
        backend: config.inference.backend,
        nodeEnv: config.nodeEnv,
        inference: config.pythonManaged.managed
          ? '平台托管，推理服务由平台自动拉起'
          : '外部部署，需要自行启动推理服务',
      },
      'ACE-Step 1.5 Node.js 平台已启动',
    );
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      logger.fatal(
        { port: config.port, host: config.host },
        `端口 ${config.port} 已被占用，平台无法启动。请修改 .env 里的 PORT，或用安装脚本的 --port 指定其他端口`,
      );
    } else {
      logger.fatal({ err: error }, 'HTTP 服务启动失败');
    }
    process.exit(1);
  });

  // 启动时探测一次推理服务，仅记录日志，不阻塞平台启动
  void backend
    .checkHealth(STARTUP_HEALTH_TIMEOUT_MS)
    .then((health) => {
      if (health.reachable) {
        logger.info(
          { loadedModel: health.loadedModel, loadedLmModel: health.loadedLmModel },
          '推理服务在线',
        );
      } else {
        logger.warn({ reason: health.error.message }, '推理服务暂时不可用，平台仍会启动');
      }
    })
    .catch((error: unknown) => {
      logger.warn({ reason: error instanceof Error ? error.message : String(error) }, '推理服务探测失败');
    });

  let isShuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info({ signal }, '正在关闭平台');

    const forceExit = setTimeout(() => {
      logger.error('关闭超时，强制退出');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();

    server.close(() => {
      void Promise.allSettled([store.flush(), backend.close()]).then((results) => {
        for (const result of results) {
          if (result.status === 'rejected') {
            logger.error({ err: result.reason }, '关闭时释放资源失败');
          }
        }
        clearTimeout(forceExit);
        process.exit(0);
      });
    });
    // 浏览器轮询/长连接可能让空闲 keep-alive 连接拖住 close 回调，主动断开避免卡到强制退出
    server.closeIdleConnections?.();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, '未处理的 Promise 拒绝');
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, '未捕获的异常，进程即将退出');
    process.exit(1);
  });
}

main().catch((error: unknown) => {
  console.error('平台启动失败：', error);
  process.exit(1);
});
