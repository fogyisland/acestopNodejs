import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { envelope, sendJson, startFakeUpstream, type FakeUpstream, type FakeUpstreamHandler } from './helpers/fakeUpstream.js';
import { binaryParser, createTestContext, type TestContext } from './helpers/testApp.js';

const openUpstreams: FakeUpstream[] = [];
const openContexts: TestContext[] = [];

afterEach(async () => {
  await Promise.all(openUpstreams.splice(0).map((upstream) => upstream.close()));
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
});

async function setup(
  handler: FakeUpstreamHandler,
  options: { maxUploadMb?: number } = {},
): Promise<TestContext & { upstream: FakeUpstream }> {
  const upstream = await startFakeUpstream(handler);
  openUpstreams.push(upstream);
  const context = await createTestContext({ baseUrl: upstream.baseUrl, ...options });
  openContexts.push(context);
  return { ...context, upstream };
}

async function setupWithoutUpstream(): Promise<TestContext> {
  const context = await createTestContext({ baseUrl: 'http://127.0.0.1:1' });
  openContexts.push(context);
  return context;
}

function notFound(response: Parameters<FakeUpstreamHandler>[1]): void {
  sendJson(response, 404, { detail: 'not found' });
}

/** 模拟 acestep-api 的系统类接口 */
function createSystemHandler(): FakeUpstreamHandler {
  return (req, res) => {
    const path = new URL(req.url, 'http://acestep.local').pathname;
    switch (path) {
      case '/health':
        sendJson(
          res,
          200,
          envelope({
            status: 'ok',
            service: 'ACE-Step API',
            version: '1.0',
            models_initialized: true,
            llm_initialized: true,
            loaded_model: 'acestep-v15-turbo',
            loaded_lm_model: 'acestep-5Hz-lm-0.6B',
          }),
        );
        return;
      case '/v1/models':
        sendJson(
          res,
          200,
          envelope({
            models: [
              { name: 'acestep-v15-turbo', is_default: true, is_loaded: true, supported_task_types: ['text2music', 'cover', 'repaint'] },
              { name: 'acestep-v15-base', is_default: false, is_loaded: false, supported_task_types: ['text2music', 'extract', 'lego', 'complete'] },
            ],
            default_model: 'acestep-v15-turbo',
            lm_models: [{ name: 'acestep-5Hz-lm-0.6B', is_loaded: true }],
            loaded_lm_model: 'acestep-5Hz-lm-0.6B',
            llm_initialized: true,
          }),
        );
        return;
      case '/v1/init':
        sendJson(
          res,
          200,
          envelope({
            message: 'Model initialization completed',
            slot: 1,
            loaded_model: 'acestep-v15-base',
            loaded_lm_model: null,
            models: [{ name: 'acestep-v15-base', is_default: true, is_loaded: true }],
            lm_models: [],
            llm_initialized: false,
          }),
        );
        return;
      case '/v1/stats':
        sendJson(
          res,
          200,
          envelope({
            jobs: { total: 3, queued: 1, running: 1, succeeded: 1, failed: 0 },
            queue_size: 1,
            queue_maxsize: 200,
            avg_job_seconds: 8.5,
          }),
        );
        return;
      case '/format_input':
        sendJson(
          res,
          200,
          envelope({
            caption: 'enhanced caption',
            lyrics: 'formatted lyrics',
            bpm: 120,
            key_scale: 'C Major',
            time_signature: '4',
            duration: 180,
            vocal_language: 'zh',
          }),
        );
        return;
      case '/create_random_sample': {
        const body = req.json() as { sample_type?: string };
        if (body.sample_type === 'custom_mode') {
          sendJson(
            res,
            200,
            envelope({
              think: true,
              caption: 'anime pop rock',
              lyrics: '[Verse 1]\nhello',
              bpm: 100,
              duration: 160,
              keyscale: 'B minor',
              language: 'zh',
              timesignature: '4',
            }),
          );
          return;
        }
        sendJson(res, 200, envelope({ description: 'a soft Bengali love song', instrumental: false, vocal_language: 'bn' }));
        return;
      }
      default:
        notFound(res);
    }
  };
}

describe('任务生命周期', () => {
  it('创建 → 轮询 → 播放 → 下载 → 删除', async () => {
    let taskState: 'running' | 'succeeded' = 'running';
    const { app, upstream } = await setup((req, res) => {
      const path = new URL(req.url, 'http://acestep.local').pathname;

      if (path === '/release_task') {
        sendJson(res, 200, envelope({ task_id: 'task-1', status: 'queued', queue_position: 2 }));
        return;
      }

      if (path === '/query_result') {
        const body = req.json() as { task_id_list: string[] };
        const items = body.task_id_list.map((taskId) =>
          taskState === 'succeeded' && taskId === 'task-1'
            ? {
                task_id: taskId,
                status: 1,
                result: JSON.stringify([
                  {
                    file: '/tmp/api_audio/task-1_0.mp3',
                    status: 1,
                    create_time: 1_700_000_000,
                    prompt: 'lofi beat',
                    lyrics: '[Verse]\nhello',
                    metas: { bpm: 90, duration: 45, genres: '', keyscale: 'C Major', timesignature: '4' },
                    seed_value: '7',
                    lm_model: 'lm-0.6B',
                    dit_model: 'acestep-v15-turbo',
                  },
                ]),
              }
            : {
                task_id: taskId,
                status: 0,
                result: JSON.stringify([{ file: '', status: 0, progress: 0.4, stage: 'generating', error: null }]),
              },
        );
        sendJson(res, 200, envelope(items));
        return;
      }

      if (path === '/v1/audio') {
        const audio = Buffer.from('0123456789');
        if (req.headers.range === 'bytes=0-4') {
          res.statusCode = 206;
          res.setHeader('Content-Type', 'audio/mpeg');
          res.setHeader('Content-Range', 'bytes 0-4/10');
          res.setHeader('Content-Length', '5');
          res.end(audio.subarray(0, 5));
          return;
        }
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', String(audio.length));
        res.end(audio);
        return;
      }

      notFound(res);
    });

    const created = await request(app).post('/api/tasks').send({ prompt: 'lofi beat', batch_size: 1, thinking: true });
    expect(created.status).toBe(202);
    expect(created.body).toMatchObject({ taskId: 'task-1', status: 'queued', queuePosition: 2, stage: 'queued' });
    expect(created.headers.location).toBe('/api/tasks/task-1');
    expect(upstream.requests[0]?.json()).toEqual({
      prompt: 'lofi beat',
      batch_size: 1,
      thinking: true,
      task_type: 'text2music',
    });

    const running = await request(app).post('/api/tasks/query').send({ taskIds: ['task-1'] });
    expect(running.body.tasks[0]).toMatchObject({
      status: 'running',
      stage: 'generating',
      progress: 0.4,
      queuePosition: null,
    });

    taskState = 'succeeded';
    const done = await request(app).post('/api/tasks/query').send({ taskIds: ['task-1'] });
    const output = done.body.tasks[0].outputs[0];
    expect(done.body.tasks[0].status).toBe('succeeded');
    expect(output.audioUrl).toMatch(/^\/api\/audio\/[0-9a-f-]{36}$/);
    expect(output.metas).toEqual({ bpm: 90, duration: 45, genres: '', keyScale: 'C Major', timeSignature: '4' });
    expect(output.seedValue).toBe('7');
    expect(output.ditModel).toBe('acestep-v15-turbo');
    // 不向前端泄露上游文件路径
    expect(JSON.stringify(done.body)).not.toContain('/tmp/api_audio');

    const again = await request(app).post('/api/tasks/query').send({ taskIds: ['task-1'] });
    expect(again.body.tasks[0].outputs[0].audioUrl).toBe(output.audioUrl);

    const audio = await request(app).get(output.audioUrl).buffer(true).parse(binaryParser);
    expect(audio.status).toBe(200);
    expect(audio.headers['content-type']).toBe('audio/mpeg');
    expect((audio.body as Buffer).toString()).toBe('0123456789');

    const partial = await request(app).get(output.audioUrl).set('Range', 'bytes=0-4').buffer(true).parse(binaryParser);
    expect(partial.status).toBe(206);
    expect(partial.headers['content-range']).toBe('bytes 0-4/10');
    expect((partial.body as Buffer).toString()).toBe('01234');

    const download = await request(app)
      .get(output.audioUrl)
      .query({ download: '1', filename: '我的歌.mp3' })
      .buffer(true)
      .parse(binaryParser);
    expect(download.headers['content-disposition']).toContain("filename*=UTF-8''%E6%88%91%E7%9A%84%E6%AD%8C.mp3");

    const history = await request(app).get('/api/tasks');
    expect(history.body.total).toBe(1);
    expect(history.body.tasks[0].outputs[0].audioUrl).toBe(output.audioUrl);

    const single = await request(app).get('/api/tasks/task-1');
    expect(single.status).toBe(200);

    const removed = await request(app).delete('/api/tasks/task-1');
    expect(removed.status).toBe(204);
    expect((await request(app).get(output.audioUrl)).status).toBe(404);
    expect((await request(app).get('/api/tasks/task-1')).status).toBe(404);
  });

  it('兼容 /v1/audio?path= 形式的文件字段', async () => {
    const { app } = await setup((req, res) => {
      const path = new URL(req.url, 'http://acestep.local').pathname;
      if (path === '/release_task') {
        sendJson(res, 200, envelope({ task_id: 'task-url', status: 'queued', queue_position: 1 }));
        return;
      }
      if (path === '/query_result') {
        sendJson(
          res,
          200,
          envelope([
            {
              task_id: 'task-url',
              status: 1,
              result: JSON.stringify([{ file: '/v1/audio?path=%2Ftmp%2Fapi_audio%2Fx.mp3', status: 1, metas: {} }]),
            },
          ]),
        );
        return;
      }
      if (path === '/v1/audio') {
        expect(req.url).toContain('path=%2Ftmp%2Fapi_audio%2Fx.mp3');
        res.setHeader('Content-Type', 'audio/mpeg');
        res.end('audio');
        return;
      }
      notFound(res);
    });

    await request(app).post('/api/tasks').send({ prompt: 'x' });
    const queried = await request(app).post('/api/tasks/query').send({ taskIds: ['task-url'] });
    const audioUrl = queried.body.tasks[0].outputs[0].audioUrl as string;

    const audio = await request(app).get(audioUrl).buffer(true).parse(binaryParser);
    expect(audio.status).toBe(200);
    expect((audio.body as Buffer).toString()).toBe('audio');
  });

  it('仍在排队时保留队列位置', async () => {
    const { app } = await setup((req, res) => {
      const path = new URL(req.url, 'http://acestep.local').pathname;
      if (path === '/release_task') {
        sendJson(res, 200, envelope({ task_id: 'task-queued', status: 'queued', queue_position: 3 }));
        return;
      }
      if (path === '/query_result') {
        sendJson(
          res,
          200,
          envelope([
            {
              task_id: 'task-queued',
              status: 0,
              result: JSON.stringify([{ file: '', status: 0, progress: 0, stage: 'queued', error: null }]),
            },
          ]),
        );
        return;
      }
      notFound(res);
    });

    await request(app).post('/api/tasks').send({ prompt: 'x' });
    const queried = await request(app).post('/api/tasks/query').send({ taskIds: ['task-queued'] });

    expect(queried.body.tasks[0]).toMatchObject({ status: 'queued', stage: 'queued', queuePosition: 3 });
  });

  it('上游丢失任务时标记为失败', async () => {
    const { app } = await setup((req, res) => {
      const path = new URL(req.url, 'http://acestep.local').pathname;
      if (path === '/release_task') {
        sendJson(res, 200, envelope({ task_id: 'task-lost', status: 'queued', queue_position: 1 }));
        return;
      }
      if (path === '/query_result') {
        sendJson(res, 200, envelope([{ task_id: 'task-lost', status: 0, result: '[]' }]));
        return;
      }
      notFound(res);
    });

    await request(app).post('/api/tasks').send({ prompt: 'x' });
    const queried = await request(app).post('/api/tasks/query').send({ taskIds: ['task-lost'] });

    expect(queried.body.tasks[0].status).toBe('failed');
    expect(queried.body.tasks[0].error).toContain('推理服务已丢失该任务');
    expect((await request(app).get('/api/tasks/task-lost')).body.status).toBe('failed');
  });

  it('查询不存在的任务返回失败视图且不写入历史', async () => {
    const { app } = await setup((req, res) => {
      const path = new URL(req.url, 'http://acestep.local').pathname;
      if (path === '/query_result') {
        sendJson(res, 200, envelope([{ task_id: 'ghost', status: 0, result: '[]' }]));
        return;
      }
      notFound(res);
    });

    const queried = await request(app).post('/api/tasks/query').send({ taskIds: ['ghost'] });
    expect(queried.body.tasks[0]).toMatchObject({ taskId: 'ghost', status: 'failed' });
    expect(queried.body.tasks[0].error).toContain('任务不存在');
    expect((await request(app).get('/api/tasks')).body.total).toBe(0);
  });

  it('上游返回失败状态时记录错误信息', async () => {
    const { app } = await setup((req, res) => {
      const path = new URL(req.url, 'http://acestep.local').pathname;
      if (path === '/release_task') {
        sendJson(res, 200, envelope({ task_id: 'task-fail', status: 'queued', queue_position: 1 }));
        return;
      }
      if (path === '/query_result') {
        sendJson(
          res,
          200,
          envelope([
            {
              task_id: 'task-fail',
              status: 2,
              result: JSON.stringify([{ file: '', status: 2, stage: 'failed', error: 'CUDA out of memory' }]),
            },
          ]),
        );
        return;
      }
      notFound(res);
    });

    await request(app).post('/api/tasks').send({ prompt: 'x' });
    const queried = await request(app).post('/api/tasks/query').send({ taskIds: ['task-fail'] });

    expect(queried.body.tasks[0]).toMatchObject({ status: 'failed', error: 'CUDA out of memory', outputs: [] });
  });
});

describe('multipart 提交', () => {
  it('转发源音频与表单字段', async () => {
    const { app, upstream } = await setup((_req, res) => {
      sendJson(res, 200, envelope({ task_id: 'task-upload', status: 'queued', queue_position: 1 }));
    });

    const created = await request(app)
      .post('/api/tasks')
      .field('prompt', 'remix this')
      .field('task_type', 'repaint')
      .field('repainting_start', '10')
      .field('repainting_end', '20')
      .field('thinking', 'false')
      .attach('src_audio', Buffer.from('fake-audio-bytes'), { filename: 'song.mp3', contentType: 'audio/mpeg' });

    expect(created.status).toBe(202);
    expect(created.body.request.hasSrcAudio).toBe(true);

    const form = await upstream.requests[0]!.form();
    expect(form.get('prompt')).toBe('remix this');
    expect(form.get('task_type')).toBe('repaint');
    expect(form.get('repainting_start')).toBe('10');
    expect(form.get('repainting_end')).toBe('20');
    expect(form.get('thinking')).toBe('false');

    const file = form.get('src_audio');
    expect(file).toBeInstanceOf(File);
    expect((file as File).name).toBe('song.mp3');
    expect(await (file as File).text()).toBe('fake-audio-bytes');
  });

  it('参考音频与源音频可以同时上传', async () => {
    const { app, upstream } = await setup((_req, res) => {
      sendJson(res, 200, envelope({ task_id: 'task-both', status: 'queued', queue_position: 1 }));
    });

    const created = await request(app)
      .post('/api/tasks')
      .field('prompt', 'cover')
      .field('task_type', 'cover')
      .attach('src_audio', Buffer.from('source'), { filename: 'source.wav', contentType: 'audio/wav' })
      .attach('reference_audio', Buffer.from('reference'), { filename: 'reference.flac', contentType: 'audio/flac' });

    expect(created.status).toBe(202);
    expect(created.body.request).toMatchObject({ hasSrcAudio: true, hasReferenceAudio: true });

    const form = await upstream.requests[0]!.form();
    expect(form.get('src_audio')).toBeInstanceOf(File);
    expect(form.get('reference_audio')).toBeInstanceOf(File);
  });
});

describe('任务参数校验', () => {
  it('缺少内容时返回 400 且不请求上游', async () => {
    const { app, upstream } = await setup((_req, res) => {
      sendJson(res, 200, envelope({ task_id: 'never', status: 'queued' }));
    });

    const created = await request(app).post('/api/tasks').send({});
    expect(created.status).toBe(400);
    expect(created.body.error.code).toBe('VALIDATION_ERROR');
    expect(created.body.error.message).toContain('请至少填写');
    expect(upstream.requests).toHaveLength(0);
  });

  it('编辑类任务缺少源音频时返回 400', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 200, envelope({ task_id: 'never', status: 'queued' }));
    });

    const created = await request(app).post('/api/tasks').send({ prompt: 'remix', task_type: 'cover' });
    expect(created.status).toBe(400);
    expect(JSON.stringify(created.body.error.details)).toContain('需要源音频');
  });

  it('请求体不是合法 JSON 时返回 400', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 200, envelope({ task_id: 'never', status: 'queued' }));
    });

    const created = await request(app)
      .post('/api/tasks')
      .set('Content-Type', 'application/json')
      .send('{"prompt": ');
    expect(created.status).toBe(400);
    expect(created.body.error.message).toContain('不是合法的 JSON');
  });

  it('请求体是数组时返回 400', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 200, envelope({ task_id: 'never', status: 'queued' }));
    });

    const created = await request(app).post('/api/tasks').send([{ prompt: 'x' }]);
    expect(created.status).toBe(400);
  });

  it('不支持的文件类型返回 415', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 200, envelope({ task_id: 'never', status: 'queued' }));
    });

    const created = await request(app)
      .post('/api/tasks')
      .field('prompt', 'x')
      .field('task_type', 'cover')
      .attach('src_audio', Buffer.from('text'), { filename: 'notes.txt', contentType: 'text/plain' });

    expect(created.status).toBe(415);
    expect(created.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('超过大小限制返回 413', async () => {
    const { app } = await setup(
      (_req, res) => {
        sendJson(res, 200, envelope({ task_id: 'never', status: 'queued' }));
      },
      { maxUploadMb: 1 },
    );

    const oversized = Buffer.alloc(1024 * 1024 + 1024, 1);
    const created = await request(app)
      .post('/api/tasks')
      .field('prompt', 'x')
      .field('task_type', 'cover')
      .attach('src_audio', oversized, { filename: 'big.mp3', contentType: 'audio/mpeg' });

    expect(created.status).toBe(413);
    expect(created.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('查询与分页参数非法时返回 400', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 200, envelope([]));
    });

    expect((await request(app).post('/api/tasks/query').send({ taskIds: [] })).status).toBe(400);
    expect((await request(app).post('/api/tasks/query').send({})).status).toBe(400);
    expect((await request(app).get('/api/tasks?limit=0')).status).toBe(400);
    expect((await request(app).get('/api/tasks/not valid')).status).toBe(400);
  });
});

describe('系统接口', () => {
  it('健康检查返回平台与上游状态', async () => {
    const { app } = await setup(createSystemHandler());

    const live = await request(app).get('/api/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('ok');

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.upstream).toMatchObject({
      reachable: true,
      loadedModel: 'acestep-v15-turbo',
      llmInitialized: true,
    });
  });

  it('推理服务不可用时健康检查返回 degraded', async () => {
    const { app } = await setupWithoutUpstream();

    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('degraded');
    expect(health.body.upstream.reachable).toBe(false);
    expect(health.body.upstream.error.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('模型列表与模型切换', async () => {
    const { app, upstream } = await setup(createSystemHandler());

    const models = await request(app).get('/api/models');
    expect(models.status).toBe(200);
    expect(models.body.defaultModel).toBe('acestep-v15-turbo');
    expect(models.body.models[0]).toMatchObject({ name: 'acestep-v15-turbo', isDefault: true, isLoaded: true });
    expect(models.body.lmModels[0]).toEqual({ name: 'acestep-5Hz-lm-0.6B', isLoaded: true });

    const switched = await request(app).post('/api/models/init').send({ model: 'acestep-v15-base', slot: 1 });
    expect(switched.status).toBe(200);
    expect(switched.body.loadedModel).toBe('acestep-v15-base');
    expect(upstream.requests.at(-1)?.json()).toEqual({ model: 'acestep-v15-base', slot: 1 });

    const invalid = await request(app).post('/api/models/init').send({ slot: 9 });
    expect(invalid.status).toBe(400);
  });

  it('服务统计', async () => {
    const { app } = await setup(createSystemHandler());

    const stats = await request(app).get('/api/stats');
    expect(stats.body).toEqual({
      jobs: { total: 3, queued: 1, running: 1, succeeded: 1, failed: 0 },
      queueSize: 1,
      queueMaxSize: 200,
      avgJobSeconds: 8.5,
    });
  });

  it('LM 润色', async () => {
    const { app, upstream } = await setup(createSystemHandler());

    const formatted = await request(app)
      .post('/api/format')
      .send({ prompt: 'pop rock', lyrics: 'hello', metadata: { duration: 180, keyScale: 'C Major' } });

    expect(formatted.status).toBe(200);
    expect(formatted.body).toMatchObject({
      caption: 'enhanced caption',
      lyrics: 'formatted lyrics',
      bpm: 120,
      keyScale: 'C Major',
      timeSignature: '4',
      duration: 180,
      vocalLanguage: 'zh',
      engine: 'llm',
    });

    const upstreamBody = upstream.requests.at(-1)?.json() as { param_obj: string };
    expect(JSON.parse(upstreamBody.param_obj)).toEqual({ duration: 180, key: 'C Major' });

    expect((await request(app).post('/api/format').send({ prompt: '', lyrics: '' })).status).toBe(400);
  });

  it('随机示例（两种模式）', async () => {
    const { app } = await setup(createSystemHandler());

    const simple = await request(app).post('/api/samples/random').send({ sampleType: 'simple_mode' });
    expect(simple.body).toMatchObject({
      sampleType: 'simple_mode',
      description: 'a soft Bengali love song',
      instrumental: false,
      vocalLanguage: 'bn',
      caption: null,
    });

    const custom = await request(app).post('/api/samples/random').send({ sampleType: 'custom_mode' });
    expect(custom.body).toMatchObject({
      sampleType: 'custom_mode',
      think: true,
      caption: 'anime pop rock',
      bpm: 100,
      duration: 160,
      keyScale: 'B minor',
      timeSignature: '4',
      language: 'zh',
    });
  });

  it('未知接口返回 404', async () => {
    const { app } = await setup(createSystemHandler());

    const missing = await request(app).get('/api/unknown');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });
});

describe('上游错误映射', () => {
  it('API Key 不匹配返回 502 并提示检查配置', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 401, { detail: 'Invalid API key' });
    });

    const response = await request(app).post('/api/tasks').send({ prompt: 'x' });
    expect(response.status).toBe(502);
    expect(response.body.error.message).toContain('ACESTEP_API_KEY');
  });

  it('推理服务不可达返回 502', async () => {
    const { app } = await setupWithoutUpstream();

    const response = await request(app).post('/api/tasks').send({ prompt: 'x' });
    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('队列已满返回 429', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 429, { detail: 'Server busy: queue is full' });
    });

    const response = await request(app).post('/api/tasks').send({ prompt: 'x' });
    expect(response.status).toBe(429);
    expect(response.body.error.message).toContain('队列已满');
  });

  it('上游业务错误返回 502', async () => {
    const { app } = await setup((_req, res) => {
      sendJson(res, 200, envelope(null, 500, 'DiT model not initialized'));
    });

    const response = await request(app).post('/api/tasks').send({ prompt: 'x' });
    expect(response.status).toBe(502);
    expect(response.body.error.message).toContain('DiT model not initialized');
  });
});
