import request from 'supertest';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { CloudLlmClient } from '../src/llm/cloudLlmClient.js';
import { buildLyricsUserMessage, parseCloudLyrics } from '../src/services/lyricsPrompt.js';
import { startFakeAceServer } from './helpers/fakeAceServer.js';
import { startFakeUpstream, type FakeUpstream } from './helpers/fakeUpstream.js';
import { createCppTestContext, createTestContext, type TestContext } from './helpers/testApp.js';

const openUpstreams: FakeUpstream[] = [];
const openContexts: TestContext[] = [];

afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
  await Promise.all(openUpstreams.splice(0).map((upstream) => upstream.close()));
});

const CLOUD_LYRICS_JSON = JSON.stringify({
  caption: 'An upbeat pop rock track with twangy electric guitars.',
  lyrics: '[Verse 1]\nThe city is quiet now\n[chorus]\nWe keep the lights on',
  bpm: 124,
  keyScale: 'C Major',
  timeSignature: '4',
  duration: 180,
  vocalLanguage: 'en',
});

async function startFakeCloud(content: string, status = 200): Promise<FakeUpstream> {
  const upstream = await startFakeUpstream((req, res) => {
    if (new URL(req.url, 'http://acestep.local').pathname !== '/chat/completions') {
      res.statusCode = 404;
      res.end('{"error":"not found"}');
      return;
    }
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
  openUpstreams.push(upstream);
  return upstream;
}

describe('CloudLlmClient', () => {
  it('按 OpenAI 兼容格式发送请求并返回内容', async () => {
    const upstream = await startFakeCloud('写好的歌词');
    const client = new CloudLlmClient({
      baseUrl: upstream.baseUrl,
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      temperature: 0.7,
      timeoutMs: 5_000,
      logger: pino({ level: 'silent' }),
    });

    const content = await client.chat('系统提示', '用户内容');
    expect(content).toBe('写好的歌词');

    const sent = upstream.requests[0];
    expect(sent?.headers.authorization).toBe('Bearer sk-test');
    const body = sent?.json() as { model: string; messages: Array<{ role: string; content: string }>; temperature: number };
    expect(body.model).toBe('deepseek-chat');
    expect(body.messages[0]).toEqual({ role: 'system', content: '系统提示' });
    expect(body.messages[1]?.content).toBe('用户内容');
    expect(body.temperature).toBe(0.7);
  });

  it('接口报错时抛出可读错误', async () => {
    const upstream = await startFakeCloud('{"error":{"message":"额度用尽"}}', 402);
    const client = new CloudLlmClient({
      baseUrl: upstream.baseUrl,
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      temperature: 0.8,
      timeoutMs: 5_000,
      logger: pino({ level: 'silent' }),
    });

    await expect(client.chat('a', 'b')).rejects.toThrow(/额度用尽/);
  });
});

describe('parseCloudLyrics', () => {
  it('容忍 Markdown 代码块和多余文字', () => {
    const parsed = parseCloudLyrics(`这是结果：\n\`\`\`json\n${CLOUD_LYRICS_JSON}\n\`\`\`\n谢谢`);
    expect(parsed.lyrics).toContain('We keep the lights on');
    expect(parsed.bpm).toBe(124);
    expect(parsed.duration).toBe(180);
  });

  it('不是 JSON 时报错', () => {
    expect(() => parseCloudLyrics('完全不是 JSON')).toThrow(/无法解析/);
  });

  it('用户消息里带上描述、草稿、语言和时长', () => {
    const message = buildLyricsUserMessage({
      prompt: '温暖的独立民谣',
      lyrics: '[Verse 1]\n窗外的雨停了',
      language: 'zh',
      duration: 120,
      sections: 4,
      style: 'expand',
    });

    expect(message).toContain('温暖的独立民谣');
    expect(message).toContain('窗外的雨停了');
    expect(message).toContain('zh');
    expect(message).toContain('120 秒');
  });
});

describe('歌词扩展：云端优先', () => {
  it('健康检查报告云端模型状态（不含密钥）', async () => {
    const withoutCloud = await createTestContext({ baseUrl: 'http://127.0.0.1:1' });
    openContexts.push(withoutCloud);
    const plain = await request(withoutCloud.app).get('/api/health');
    expect(plain.status).toBe(200);
    expect(plain.body.cloudLlm).toEqual({ configured: false, model: 'gpt-4o-mini' });

    const cloud = await startFakeCloud(CLOUD_LYRICS_JSON);
    const withCloud = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: cloud.baseUrl, apiKey: 'sk-secret-value', model: 'deepseek-chat' },
    });
    openContexts.push(withCloud);
    const configured = await request(withCloud.app).get('/api/health');
    expect(configured.body.cloudLlm).toEqual({ configured: true, model: 'deepseek-chat' });
    expect(JSON.stringify(configured.body)).not.toContain('sk-secret-value');
  });

  it('配置了云端模型时走云端', async () => {
    const cloud = await startFakeCloud(CLOUD_LYRICS_JSON);
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: cloud.baseUrl, apiKey: 'sk-test', model: 'deepseek-chat' },
    });
    openContexts.push(context);

    const response = await request(context.app)
      .post('/api/lyrics')
      .send({ prompt: '明快的流行摇滚', lyrics: '随手一句', duration: 180, style: 'expand' });

    expect(response.status).toBe(200);
    expect(response.body.engine).toBe('cloud');
    expect(response.body.lyrics).toContain('[Verse 1]');
    expect(response.body.lyrics).toContain('We keep the lights on');
    expect(response.body.caption).toContain('pop rock');
    expect(response.body.bpm).toBe(124);
    expect(response.body.note).toContain('云端模型');

    const sent = cloud.requests[0];
    const body = sent?.json() as { messages: Array<{ role: string; content: string }> };
    expect(body.messages[0]?.content).toContain('JSON');
    expect(body.messages[1]?.content).toContain('明快的流行摇滚');
  });

  it('配置了云端模型时润色也走云端', async () => {
    const cloud = await startFakeCloud(CLOUD_LYRICS_JSON);
    const context = await createTestContext({
      baseUrl: 'http://127.0.0.1:1',
      cloud: { baseUrl: cloud.baseUrl, apiKey: 'sk-test', model: 'deepseek-chat' },
    });
    openContexts.push(context);

    const response = await request(context.app)
      .post('/api/format')
      .send({ prompt: '明快的流行摇滚', lyrics: '随手一句', metadata: { duration: 180 } });

    expect(response.status).toBe(200);
    expect(response.body.engine).toBe('cloud');
    expect(response.body.caption).toContain('pop rock');
    expect(response.body.lyrics).toContain('We keep the lights on');
    expect(response.body.bpm).toBe(124);
    expect(response.body.note).toContain('云端模型');
  });

  it('云端失败时自动降级到本地，并说明原因', async () => {
    const cloud = await startFakeCloud('{"error":{"message":"服务不可用"}}', 500);
    const aceServer = await startFakeAceServer({ lm: 'disabled' });
    const context = await createCppTestContext({
      port: aceServer.port,
      cloud: { baseUrl: cloud.baseUrl, apiKey: 'sk-test', model: 'deepseek-chat' },
    });
    openContexts.push(context);

    const response = await request(context.app)
      .post('/api/lyrics')
      .send({ prompt: '明快的流行摇滚', lyrics: '[Verse]\n主歌一句', style: 'expand' });

    expect(response.status).toBe(200);
    expect(response.body.engine).toBe('rule');
    expect(response.body.lyrics).toContain('主歌一句');
    expect(response.body.note).toContain('云端模型不可用');
  });
});
