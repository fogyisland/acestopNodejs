import { Router } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import { CloudLlmClient } from '../llm/cloudLlmClient.js';
import { parseBody } from '../middleware/validate.js';
import type { CloudSettingsStore } from '../services/cloudSettings.js';

const saveSettingsSchema = z.object({
  baseUrl: z.string({ error: '请填写接口地址' }).min(1, { error: '请填写接口地址' }).max(500),
  /** 留空表示沿用已经保存的密钥 */
  apiKey: z.string().max(500).nullish(),
  model: z.string({ error: '请填写模型名' }).min(1, { error: '请填写模型名' }).max(200),
  temperature: z.coerce.number().min(0).max(2).default(0.8),
  timeoutMs: z.coerce.number().int().min(1000).max(600_000).default(60_000),
});

export interface SettingsRouterDependencies {
  store: CloudSettingsStore;
  logger: Logger;
}

/**
 * 云端模型设置：界面上填写的 API Key 等信息保存在 data 目录的 JSON 文件里，
 * 优先级高于环境变量。密钥不会回传给界面，只给掩码形式。
 */
export function createSettingsRouter(dependencies: SettingsRouterDependencies): Router {
  const router = Router();
  const { store, logger } = dependencies;

  router.get('/cloud', (_req, res) => {
    res.json(store.view());
  });

  router.put('/cloud', async (req, res) => {
    const input = parseBody(saveSettingsSchema, req.body, '云端模型设置校验失败');
    const view = await store.save({
      baseUrl: input.baseUrl.trim(),
      apiKey: input.apiKey === undefined || input.apiKey === null ? null : input.apiKey.trim(),
      model: input.model.trim(),
      temperature: input.temperature,
      timeoutMs: input.timeoutMs,
    });
    res.json(view);
  });

  router.delete('/cloud', async (_req, res) => {
    res.json(await store.clear());
  });

  /** 用当前配置发一条最短的请求，验证地址、密钥和模型是否可用 */
  router.post('/cloud/test', async (req, res) => {
    // 允许带上界面里还没保存的填写内容，不用先保存再测
    const override = parseBody(
      saveSettingsSchema.partial(),
      req.body ?? {},
      '云端模型设置校验失败',
    );

    const current = store.load();
    const settings = {
      baseUrl: override.baseUrl?.trim() || current.baseUrl,
      apiKey:
        override.apiKey === undefined || override.apiKey === null || override.apiKey.trim().length === 0
          ? current.apiKey
          : override.apiKey.trim(),
      model: override.model?.trim() || current.model,
      temperature: override.temperature ?? current.temperature,
      timeoutMs: override.timeoutMs ?? current.timeoutMs,
    };

    if (settings.apiKey.length === 0) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: '还没有配置 API Key，填上密钥后再测试。',
          details: null,
        },
      });
      return;
    }

    const client = new CloudLlmClient({
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      temperature: settings.temperature,
      timeoutMs: settings.timeoutMs,
      logger,
    });

    const startedAt = Date.now();
    try {
      const content = await client.chat('只回复「好」两个字。', '连通性测试', { temperature: 0 });
      res.json({
        ok: true,
        latencyMs: Date.now() - startedAt,
        model: settings.model,
        reply: content.slice(0, 100),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn({ err: error }, '云端模型连通性测试失败');
      res.status(502).json({
        error: {
          code: 'UPSTREAM_ERROR',
          message: `连通性测试失败：${message}`,
          details: null,
        },
      });
    }
  });

  return router;
}
