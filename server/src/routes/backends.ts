import { Router } from 'express';
import { z } from 'zod';
import type { InferenceBackend } from '../backends/types.js';
import type { SwitchableBackend } from '../backends/switchableBackend.js';
import { AppError } from '../errors.js';
import { parseBody } from '../middleware/validate.js';
import type { TaskStore } from '../store/taskStore.js';

const switchSchema = z.object({
  backend: z.enum(['python', 'cpp'], { error: 'backend 只能是 python 或 cpp' }),
});

export interface BackendsRouterDependencies {
  backend: InferenceBackend;
  switchable: SwitchableBackend;
  store: TaskStore;
}

/**
 * 推理后端切换：停掉当前后端（释放显存、结束托管的推理进程），再启动另一个。
 */
export function createBackendsRouter(dependencies: BackendsRouterDependencies): Router {
  const router = Router();
  const { backend, switchable, store } = dependencies;

  router.get('/', async (_req, res) => {
    const health = await backend.checkHealth();
    res.json({
      current: backend.kind,
      health,
      /** 还有任务在跑时不允许切换，避免把队列里的任务丢掉 */
      busy: store.all().some((task) => task.status === 'queued' || task.status === 'running'),
    });
  });

  router.post('/switch', async (req, res) => {
    const input = parseBody(switchSchema, req.body, '后端参数校验失败');

    const busy = store.all().some((task) => task.status === 'queued' || task.status === 'running');
    if (busy) {
      throw new AppError('还有任务在生成中，请等任务结束后再切换后端', 409, 'VALIDATION_ERROR');
    }

    if (input.backend === backend.kind) {
      res.json({ current: backend.kind, changed: false, health: await backend.checkHealth() });
      return;
    }

    await switchable.switchTo(input.backend);
    res.json({ current: backend.kind, changed: true, health: await backend.checkHealth() });
  });

  return router;
}
