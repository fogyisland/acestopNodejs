import { Router } from 'express';
import type { Logger } from 'pino';
import type { InferenceBackend } from '../backends/types.js';
import { AppError } from '../errors.js';
import type { LyricsService } from '../services/lyricsService.js';
import type { TaskStore } from '../store/taskStore.js';
import { createAudioRouter } from './audio.js';
import { createExtendedRouter } from './extended.js';
import { createSystemRouter, type CloudLlmStatus } from './system.js';
import { createTasksRouter } from './tasks.js';

export interface ApiRouterDependencies {
  backend: InferenceBackend;
  store: TaskStore;
  logger: Logger;
  maxUploadBytes: number;
  lyricsService: LyricsService;
  cloudLlm: () => CloudLlmStatus;
  /** 平台自己的监听地址 */
  platformAddress: { host: string; port: number };
}

export function createApiRouter(dependencies: ApiRouterDependencies): Router {
  const router = Router();

  router.use(
    createSystemRouter({
      backend: dependencies.backend,
      lyricsService: dependencies.lyricsService,
      cloudLlm: dependencies.cloudLlm,
      platformAddress: dependencies.platformAddress,
    }),
  );  router.use(
    createExtendedRouter({
      backend: dependencies.backend,
      store: dependencies.store,
      maxUploadBytes: dependencies.maxUploadBytes,
    }),
  );
  router.use(
    '/tasks',
    createTasksRouter({
      backend: dependencies.backend,
      store: dependencies.store,
      logger: dependencies.logger,
      maxUploadBytes: dependencies.maxUploadBytes,
    }),
  );
  router.use(
    '/audio',
    createAudioRouter({ backend: dependencies.backend, store: dependencies.store, logger: dependencies.logger }),
  );

  router.use((req, _res, next) => {
    next(new AppError(`未找到接口：${req.method} ${req.originalUrl}`, 404, 'NOT_FOUND'));
  });

  return router;
}
