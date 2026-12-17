import { existsSync } from 'node:fs';
import { join } from 'node:path';
import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { InferenceBackend } from './backends/types.js';
import type { SwitchableBackend } from './backends/switchableBackend.js';
import type { AppConfig } from './config.js';
import { CloudLlmProvider } from './llm/cloudLlmProvider.js';
import { compression } from './middleware/compress.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createApiRouter } from './routes/index.js';
import { createBackendsRouter } from './routes/backends.js';
import { createSettingsRouter } from './routes/settings.js';
import { createUpstreamProxyRouter } from './routes/upstreamProxy.js';
import { CloudSettingsStore } from './services/cloudSettings.js';
import { LyricsService } from './services/lyricsService.js';
import type { TaskStore } from './store/taskStore.js';

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  backend: InferenceBackend;
  /** 可切换后端时提供，界面上才能切换推理后端 */
  switchable?: SwitchableBackend;
  store: TaskStore;
  /** 云端模型设置存储；不传时只用环境变量里的配置 */
  cloudSettings?: CloudSettingsStore;
}

const JSON_BODY_LIMIT = '2mb';

function securityHeaders(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  };
}

/** 生产模式下由同一端口提供前端构建产物；未构建时只提供 API */
function mountWebClient(app: Express, config: AppConfig, logger: Logger): void {
  const indexPath = join(config.webDistDir, 'index.html');
  if (!existsSync(indexPath)) {
    logger.info({ webDistDir: config.webDistDir }, '未找到前端构建产物，仅提供 API 服务');
    return;
  }

  app.use(
    express.static(config.webDistDir, {
      index: false,
      maxAge: '1h',
      // 带内容哈希的构建产物长期缓存；其余静态文件保持 1 小时
      setHeaders: (res, filePath) => {
        if (/[\\/]assets[\\/]/.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api')) {
      next();
      return;
    }
    // index.html 不缓存，保证前端更新后立即生效
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexPath);
  });
}

export function createApp(dependencies: AppDependencies): Express {
  const { config, logger, backend, store } = dependencies;
  const app = express();

  // 云端模型设置：界面保存的配置优先，其次是环境变量
  const cloudSettings =
    dependencies.cloudSettings ??
    new CloudSettingsStore({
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
  const cloudProvider = new CloudLlmProvider({ store: cloudSettings, logger });
  const lyricsService = new LyricsService({
    backend,
    getCloudClient: () => cloudProvider.client(),
    logger,
  });

  app.disable('x-powered-by');
  app.use(securityHeaders());
  app.use(
    pinoHttp({
      logger,
      // 前端定时轮询的高频接口不逐条记录请求日志（健康检查、任务进度、平台统计）
      autoLogging: {
        ignore: (req) =>
          req.url === '/api/health' ||
          req.url === '/api/health/live' ||
          req.url === '/api/tasks/query' ||
          req.url === '/api/stats',
      },
      customLogLevel: (_req, res, error) => {
        if (error !== undefined || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
    }),
  );

  if (config.corsOrigins.length > 0) {
    app.use(
      cors({
        origin: config.corsOrigins,
        methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Range'],
        exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Disposition', 'Content-Length'],
      }),
    );
  }

  // 上游接口反向代理：必须挂在 express.json() 之前，请求体要原样流式转发
  app.use('/upstream', createUpstreamProxyRouter({ backend, logger }));

  // JSON / 文本响应启用 gzip 压缩；音频流与 multipart 自动透传不压缩
  app.use(compression());

  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: JSON_BODY_LIMIT }));

  // 设置接口要挂在 /api 之前：/api 路由末尾有「未找到接口」的兜底
  app.use(
    '/api/settings',
    createSettingsRouter({ store: cloudSettings, logger }),
  );
  if (dependencies.switchable !== undefined) {
    app.use(
      '/api/backends',
      createBackendsRouter({ backend, switchable: dependencies.switchable, store }),
    );
  }
  app.use(
    '/api',
    createApiRouter({
      backend,
      store,
      logger,
      maxUploadBytes: config.maxUploadBytes,
      lyricsService,
      cloudLlm: () => {
        const view = cloudSettings.view();
        return { configured: view.configured, model: view.model };
      },
      platformAddress: { host: config.host, port: config.port },
    }),
  );
  mountWebClient(app, config, logger);
  app.use(notFoundHandler());
  app.use(errorHandler(logger));

  return app;
}
