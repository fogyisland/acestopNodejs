import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { expandLyricsWithRules, parseLyricSections } from '../src/services/lyrics.js';
import { startFakeAceServer, type FakeAceServer } from './helpers/fakeAceServer.js';
import { envelope, sendJson, startFakeUpstream, type FakeUpstream } from './helpers/fakeUpstream.js';
import { createCppTestContext, createTestContext, type TestContext } from './helpers/testApp.js';

const openUpstreams: FakeUpstream[] = [];
const openAceServers: FakeAceServer[] = [];
const openContexts: TestContext[] = [];

afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
  await Promise.all(openUpstreams.splice(0).map((upstream) => upstream.close()));
  await Promise.all(openAceServers.splice(0).map((server) => server.close()));
});

describe('歌词规则引擎', () => {
  it('解析段落标签并保留原句', () => {
    const sections = parseLyricSections('[Verse 1]\n第一行\n第二行\n\n[副歌]\n副歌一句');
    expect(sections).toHaveLength(2);
    expect(sections[0]?.title).toBe('Verse');
    expect(sections[0]?.lines).toEqual(['第一行', '第二行']);
    expect(sections[1]?.title).toBe('Chorus');
  });

  it('没有段落标签时整体视作主歌', () => {
    const sections = parseLyricSections('随手写的一句\n另一句');
    expect(sections).toHaveLength(1);
    expect(sections[0]?.title).toBe('Verse');
    expect(sections[0]?.lines).toHaveLength(2);
  });

  it('只有标记没有句子时原样保留，不生成空骨架', () => {
    const result = expandLyricsWithRules({
      prompt: '流行摇滚',
      lyrics: '[Instrumental]',
      language: 'zh',
      duration: 120,
      sections: null,
      style: 'polish',
    });

    expect(result.lyrics).toBe('[Instrumental]');
    expect(result.note).toContain('原样保留');
  });

  it('完全没有歌词时给出建议结构', () => {
    const result = expandLyricsWithRules({
      prompt: '流行摇滚',
      lyrics: '',
      language: 'zh',
      duration: 120,
      sections: null,
      style: 'polish',
    });

    expect(result.lyrics).toContain('[Verse]');
    expect(result.note).toContain('建议的段落结构');
  });

  it('扩写模式按结构模板复用已有句子', () => {
    const result = expandLyricsWithRules({
      prompt: '流行摇滚',
      lyrics: '[Verse]\n主歌第一句\n[Chorus]\n副歌一句',
      language: 'zh',
      duration: 120,
      sections: null,
      style: 'expand',
    });

    expect(result.lyrics).toContain('[Verse');
    expect(result.lyrics).toContain('[Chorus');
    expect(result.lyrics).toContain('主歌第一句');
    expect(result.lyrics).toContain('副歌一句');
    expect(result.note).toContain('规则模式');
  });

  it('整理模式保留原有段落顺序', () => {
    const result = expandLyricsWithRules({
      prompt: '流行摇滚',
      lyrics: '[Chorus]\n副歌一句\n[Verse]\n主歌第一句',
      language: 'zh',
      duration: null,
      sections: null,
      style: 'polish',
    });

    expect(result.lyrics.indexOf('副歌一句')).toBeLessThan(result.lyrics.indexOf('主歌第一句'));
    expect(result.note).toContain('整理');
  });

  it('没有歌词时只给出结构骨架', () => {
    const result = expandLyricsWithRules({
      prompt: '流行摇滚',
      lyrics: '',
      language: 'zh',
      duration: 60,
      sections: null,
      style: 'both',
    });

    expect(result.lyrics).toContain('[Verse]');
    expect(result.note).toContain('没有可用的原歌词');
  });
});

describe('POST /api/lyrics', () => {
  it('Python 后端：调用语言模型并统一段落结构', async () => {
    const upstream = await startFakeUpstream((request, response) => {
      const path = new URL(request.url, 'http://acestep.local').pathname;
      if (path === '/format_input') {
        sendJson(
          response,
          200,
          envelope({
            caption: 'An upbeat pop rock track with twangy electric guitars.',
            lyrics: '[Verse 1]\nThe city is quiet now\n[chorus]\nWe keep the lights on',
            bpm: 120,
            key_scale: 'C Major',
            time_signature: '4',
            duration: 180,
            vocal_language: 'en',
          }),
        );
        return;
      }
      sendJson(response, 404, { detail: 'not found' });
    });
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app)
      .post('/api/lyrics')
      .send({ prompt: '明快的流行摇滚', lyrics: '随手一句', language: 'en', duration: 180, style: 'both' });

    expect(response.status).toBe(200);
    expect(response.body.engine).toBe('llm');
    expect(response.body.lyrics).toContain('[Verse');
    expect(response.body.lyrics).toContain('We keep the lights on');
    expect(response.body.caption).toContain('pop rock');
    expect(response.body.bpm).toBe(120);
    expect(response.body.duration).toBe(180);
    expect(response.body.note).toContain('语言模型');

    const formatRequest = upstream.requests.find((entry) => entry.url === '/format_input');
    expect(formatRequest).toBeDefined();
  });

  it('C++ 后端没有语言模型时退回规则整理', async () => {
    const server = await startFakeAceServer({ lm: 'disabled' });
    openAceServers.push(server);
    const context = await createCppTestContext({ port: server.port });
    openContexts.push(context);

    const response = await request(context.app)
      .post('/api/lyrics')
      .send({ prompt: '明快的流行摇滚', lyrics: '[Verse]\n主歌一句', duration: 90, style: 'expand' });

    expect(response.status).toBe(200);
    expect(response.body.engine).toBe('rule');
    expect(response.body.lyrics).toContain('主歌一句');
    expect(response.body.note).toContain('没有加载语言模型');
  });

  it('缺少音乐描述时返回 400', async () => {
    const server = await startFakeAceServer();
    openAceServers.push(server);
    const context = await createCppTestContext({ port: server.port });
    openContexts.push(context);

    const response = await request(context.app).post('/api/lyrics').send({ lyrics: '只有歌词' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });
});
