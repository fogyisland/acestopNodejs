import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { envelope, sendJson, startFakeUpstream, type FakeUpstream } from './helpers/fakeUpstream.js';
import { createTestContext, type TestContext } from './helpers/testApp.js';

const openUpstreams: FakeUpstream[] = [];
const openContexts: TestContext[] = [];

afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
  await Promise.all(openUpstreams.splice(0).map((upstream) => upstream.close()));
});

describe('上游接口反向代理', () => {
  it('把 /upstream/* 转发到当前推理服务', async () => {
    const upstream = await startFakeUpstream((req, res) => {
      if (new URL(req.url, 'http://acestep.local').pathname === '/v1/models') {
        sendJson(res, 200, envelope({ models: [], default_model: null, lm_models: [], loaded_lm_model: null, llm_initialized: false }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ detail: 'not found' }));
    });
    openUpstreams.push(upstream);

    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app).get('/upstream/v1/models');
    expect(response.status).toBe(200);
    expect(response.body.code).toBe(200);
    expect(response.body.data.models).toEqual([]);
  });

  it('查询参数会原样带过去', async () => {
    let receivedUrl = '';
    const upstream = await startFakeUpstream((req, res) => {
      receivedUrl = req.url ?? '';
      sendJson(res, 200, { ok: true });
    });
    openUpstreams.push(upstream);

    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app).get('/upstream/v1/audio?path=%2Ftmp%2Fa.mp3');
    expect(response.status).toBe(200);
    expect(receivedUrl).toBe('/v1/audio?path=%2Ftmp%2Fa.mp3');
  });

  it('POST 的请求体会原样转发', async () => {
    let receivedBody = '';
    const upstream = await startFakeUpstream((req, res) => {
      receivedBody = req.body.toString('utf8');
      sendJson(res, 200, { ok: true });
    });
    openUpstreams.push(upstream);

    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app)
      .post('/upstream/release_task')
      .send({ caption: 'hello' });
    expect(response.status).toBe(200);
    expect(JSON.parse(receivedBody)).toEqual({ caption: 'hello' });
  });

  it('推理服务不可用时返回 502', async () => {
    const context = await createTestContext({ baseUrl: 'http://127.0.0.1:1' });
    openContexts.push(context);

    const response = await request(context.app).get('/upstream/health');
    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
  });
});
