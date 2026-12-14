import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { sendJson, startFakeUpstream, type FakeUpstream } from './helpers/fakeUpstream.js';
import { createTestContext, type TestContext } from './helpers/testApp.js';

const openUpstreams: FakeUpstream[] = [];
const openContexts: TestContext[] = [];

afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
  await Promise.all(openUpstreams.splice(0).map((upstream) => upstream.close()));
});

/** 模拟 OpenAI 兼容的云端模型服务 */
async function startFakeCloud(content: string): Promise<FakeUpstream> {
  const upstream = await startFakeUpstream((req, res) => {
    if (new URL(req.url, 'http://acestep.local').pathname !== '/chat/completions') {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    sendJson(res, 200, { choices: [{ message: { role: 'assistant', content } }] });
  });
  openUpstreams.push(upstream);
  return upstream;
}

describe('云端模型设置', () => {
  it('默认返回环境变量里的配置，不暴露明文密钥', async () => {
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-env-key-1234', model: 'gpt-4o-mini' },
    });
    openContexts.push(context);

    const response = await request(context.app).get('/api/settings/cloud');
    expect(response.status).toBe(200);
    expect(response.body.configured).toBe(true);
    expect(response.body.baseUrl).toBe('https://api.openai.com/v1');
    expect(response.body.model).toBe('gpt-4o-mini');
    expect(response.body.source).toBe('env');
    expect(response.body.maskedKey).not.toContain('sk-env-key-1234');
    expect(JSON.stringify(response.body)).not.toContain('sk-env-key-1234');
  });

  it('保存后写入 data 目录，并立即生效', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'acestep-settings-'));
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
      dataDir,
    });
    openContexts.push(context);

    const saved = await request(context.app).put('/api/settings/cloud').send({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ui-key-9876',
      model: 'deepseek-chat',
      temperature: 0.6,
      timeoutMs: 30000,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.configured).toBe(true);
    expect(saved.body.source).toBe('ui');
    expect(saved.body.model).toBe('deepseek-chat');
    expect(JSON.stringify(saved.body)).not.toContain('sk-ui-key-9876');

    // 配置文件确实落盘了
    const raw = await readFile(join(dataDir, 'cloud-llm.json'), 'utf8');
    expect(JSON.parse(raw)).toMatchObject({ model: 'deepseek-chat', apiKey: 'sk-ui-key-9876' });

    // 再读一次仍然是界面配置
    const reloaded = await request(context.app).get('/api/settings/cloud');
    expect(reloaded.body.source).toBe('ui');
    expect(reloaded.body.model).toBe('deepseek-chat');
  });

  it('留空密钥时沿用原来的密钥', async () => {
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-keep-me-1234', model: 'gpt-4o-mini' },
    });
    openContexts.push(context);

    const saved = await request(context.app).put('/api/settings/cloud').send({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o-mini-turbo',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.configured).toBe(true);
    expect(saved.body.maskedKey).toContain('1234');
  });

  it('清除后回到环境变量的配置', async () => {
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
    });
    openContexts.push(context);

    await request(context.app).put('/api/settings/cloud').send({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ui-key-9876',
      model: 'deepseek-chat',
    });

    const cleared = await request(context.app).delete('/api/settings/cloud');
    expect(cleared.status).toBe(200);
    expect(cleared.body.source).toBe('env');
    expect(cleared.body.configured).toBe(false);
  });

  it('测试连通性会真的请求云端模型', async () => {
    const cloud = await startFakeCloud('好');
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: cloud.baseUrl, apiKey: 'sk-test', model: 'local-mock' },
    });
    openContexts.push(context);

    const response = await request(context.app).post('/api/settings/cloud/test').send({});
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(response.body.model).toBe('local-mock');
  });

  it('没有密钥时测试连通性返回 400', async () => {
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
    });
    openContexts.push(context);

    const response = await request(context.app).post('/api/settings/cloud/test').send({});
    expect(response.status).toBe(400);
    expect(response.body.error.message).toContain('API Key');
  });

  it('参数不合法时返回中文提示', async () => {
    const context = await createTestContext({ baseUrl: 'http://127.0.0.1:1' });
    openContexts.push(context);

    const response = await request(context.app).put('/api/settings/cloud').send({ model: '' });
    expect(response.status).toBe(400);
    expect(response.body.error.message).toContain('云端模型设置');
  });
});
