import { Router } from 'express';
import type { InferenceBackend } from '../backends/types.js';
import { parseBody } from '../middleware/validate.js';
import { lyricsRequestSchema } from '../schemas/lyricsSchemas.js';
import { formatInputSchema, initModelSchema, randomSampleSchema } from '../schemas/taskSchemas.js';
import type { LyricsService } from '../services/lyricsService.js';

/** 云端大模型状态（不包含密钥本身） */
export interface CloudLlmStatus {
  /** 是否配置了云端密钥 */
  configured: boolean;
  /** 配置的模型名 */
  model: string;
}

export interface SystemRouterDependencies {
  backend: InferenceBackend;
  lyricsService: LyricsService;
  /** 每次请求都重新读取，界面改完设置立刻生效 */
  cloudLlm: () => CloudLlmStatus;
  /** 平台自己的监听地址，界面上显示"平台 API 在哪个端口" */
  platformAddress: { host: string; port: number };
}

/** 系统类接口：健康检查、模型、统计、润色、歌词扩展、随机示例，全部委托给推理后端 */
export function createSystemRouter({
  backend,
  lyricsService,
  cloudLlm,
  platformAddress,
}: SystemRouterDependencies): Router {
  const router = Router();

  router.get('/health/live', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'acestep15-node-platform',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: Date.now(),
    });
  });

  // 平台自身的健康检查始终返回 200，用 status 字段表达推理服务是否可用，方便界面展示
  router.get('/health', async (_req, res) => {
    const startedAt = Date.now();
    const platform = {
      service: 'acestep15-node-platform',
      uptimeSeconds: Math.round(process.uptime()),
      host: platformAddress.host,
      port: platformAddress.port,
    };

    const result = await backend.checkHealth();
    res.json({
      status: result.reachable ? 'ok' : 'degraded',
      platform,
      upstream: { ...result, latencyMs: Date.now() - startedAt },
      cloudLlm: cloudLlm(),
    });
  });

  router.get('/models', async (_req, res) => {
    res.json(await backend.listModels());
  });

  router.post('/models/init', async (req, res) => {
    const input = parseBody(initModelSchema, req.body, '模型切换参数校验失败');
    res.json(await backend.initModel(input));
  });

  router.get('/stats', async (_req, res) => {
    res.json(await backend.stats());
  });

  router.post('/format', async (req, res) => {
    const input = parseBody(formatInputSchema, req.body, '润色参数校验失败');
    res.json(await lyricsService.format(input));
  });

  // 歌词扩展 / 优化：优先云端大模型，其次本地语言模型，最后规则整理
  router.post('/lyrics', async (req, res) => {
    const input = parseBody(lyricsRequestSchema, req.body, '歌词参数校验失败');
    res.json(await lyricsService.expand(input));
  });

  router.post('/samples/random', async (req, res) => {
    const { sampleType } = parseBody(randomSampleSchema, req.body ?? {}, '随机示例参数校验失败');
    res.json(await backend.randomSample(sampleType));
  });

  return router;
}
