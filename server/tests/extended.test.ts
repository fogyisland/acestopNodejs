import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { envelope, sendJson, startFakeUpstream, type FakeUpstream } from './helpers/fakeUpstream.js';
import { createCppTestContext, createTestContext, type TestContext } from './helpers/testApp.js';

const openUpstreams: FakeUpstream[] = [];
const openContexts: TestContext[] = [];

afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
  await Promise.all(openUpstreams.splice(0).map((upstream) => upstream.close()));
});

/** 模拟 acestep-api 的扩展接口：LoRA、训练、评分与音频分析 */
function createExtendedHandler(): Parameters<typeof startFakeUpstream>[0] {
  return (req, res) => {
    const path = new URL(req.url, 'http://acestep.local').pathname;

    switch (path) {
      case '/v1/lora/status':
        sendJson(
          res,
          200,
          envelope({
            lora_loaded: true,
            use_lora: true,
            lora_scale: 0.8,
            adapter_type: 'lora',
            active_adapter: 'my_style',
            adapters: ['my_style'],
            scales: { my_style: 0.8 },
          }),
        );
        return;
      case '/v1/lora/load':
        sendJson(res, 200, envelope({ message: '✅ loaded', lora_path: '/data/adapter' }));
        return;
      case '/v1/lora/unload':
        sendJson(res, 200, envelope({ message: '✅ unloaded' }));
        return;
      case '/v1/lora/toggle': {
        const body = req.json() as { use_lora?: boolean };
        sendJson(res, 200, envelope({ message: '✅ toggled', use_lora: body.use_lora === true }));
        return;
      }
      case '/v1/lora/scale': {
        const body = req.json() as { scale?: number };
        sendJson(res, 200, envelope({ message: '✅ scaled', scale: body.scale ?? 1 }));
        return;
      }
      case '/v1/training/status':
        sendJson(
          res,
          200,
          envelope({
            is_training: true,
            should_stop: false,
            current_step: 120,
            current_epoch: 3,
            current_loss: 0.42,
            status: 'Training',
            tensor_dir: '/data/tensors',
            training_log: 'step 120 loss 0.42',
            steps_per_second: 1.5,
            estimated_time_remaining: 60,
            error: null,
          }),
        );
        return;
      case '/v1/training/start':
        sendJson(res, 200, envelope({ message: 'training started' }));
        return;
      case '/v1/training/stop':
        sendJson(res, 200, envelope({ message: 'stopping' }));
        return;
      case '/v1/training/export':
        sendJson(res, 200, envelope({ message: 'exported', export_path: '/data/adapters/out' }));
        return;
      case '/v1/training/load_tensor_info':
        sendJson(
          res,
          200,
          envelope({
            dataset_name: 'my_lora_dataset',
            num_samples: 12,
            custom_tag: 'my_style',
            tensor_dir: '/data/tensors',
            message: 'loaded',
          }),
        );
        return;
      case '/v1/dataset/scan':
        sendJson(
          res,
          200,
          envelope({ message: 'scanned', dataset_name: 'my_lora_dataset', num_samples: 8, labeled_count: 3 }),
        );
        return;
      case '/v1/dataset/load':
        sendJson(
          res,
          200,
          envelope({ message: 'loaded', dataset_name: 'my_lora_dataset', num_samples: 8, labeled_count: 8 }),
        );
        return;
      case '/v1/dataset/preprocess_async':
        sendJson(res, 200, envelope({ message: 'preprocessing started', task_id: 'prep-1', total: 8 }));
        return;
      case '/v1/dataset/preprocess_status':
        sendJson(
          res,
          200,
          envelope({ status: 'running', progress: '3/8', current: 3, total: 8, error: null }),
        );
        return;
      case '/v1/score':
        sendJson(res, 200, envelope({ score: 0.82, scores: { caption: 0.9, lyrics: 0.8 }, report: 'ok' }));
        return;
      case '/v1/lrc':
        sendJson(res, 200, envelope({ lrc_text: '[00:12.00]窗外的雨停了', success: true }));
        return;
      case '/release_task':
        sendJson(res, 200, envelope({ task_id: 'analysis-1', status: 'queued', queue_position: 0 }));
        return;
      case '/query_result': {
        const body = req.json() as { task_id_list: string[] };
        const items = body.task_id_list.map((taskId) => ({
          task_id: taskId,
          status: 1,
          result: JSON.stringify({
            status_message: 'Full Hardware Analysis Success',
            audio_codes: '<|audio_code_1|>',
            metas: { bpm: 96, keyscale: 'C Major', timesignature: '4', duration: 12, genres: '民谣' },
            prompt: '温暖的独立民谣',
            lyrics: '[Verse 1]\n窗外的雨停了',
            language: 'zh',
          }),
        }));
        sendJson(res, 200, envelope(items));
        return;
      }
      default:
        res.statusCode = 404;
        res.end(JSON.stringify({ detail: 'not found' }));
    }
  };
}

describe('LoRA 运行时适配器', () => {
  it('查询状态并透传上游字段', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app).get('/api/lora/status');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      loaded: true,
      active: true,
      scale: 0.8,
      adapterType: 'lora',
      activeAdapter: 'my_style',
      adapters: ['my_style'],
    });
  });

  it('加载、停用、调整强度、卸载', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const loaded = await request(context.app).post('/api/lora/load').send({ lora_path: '/data/adapter' });
    expect(loaded.status).toBe(200);

    const toggled = await request(context.app).post('/api/lora/toggle').send({ use_lora: false });
    expect(toggled.status).toBe(200);
    expect(toggled.body.active).toBe(true);

    const scaled = await request(context.app).post('/api/lora/scale').send({ scale: 0.5 });
    expect(scaled.status).toBe(200);

    const unloaded = await request(context.app).post('/api/lora/unload').send({});
    expect(unloaded.status).toBe(200);

    const paths = upstream.requests.map((entry) => new URL(entry.url, 'http://x').pathname);
    expect(paths).toContain('/v1/lora/load');
    expect(paths).toContain('/v1/lora/toggle');
    expect(paths).toContain('/v1/lora/scale');
    expect(paths).toContain('/v1/lora/unload');
  });

  it('缺少路径时返回中文校验错误', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app).post('/api/lora/load').send({});
    expect(response.status).toBe(400);
    expect(response.body.error.message).toContain('适配器路径');
  });
});

describe('音频分析（LM Codes 与音乐理解）', () => {
  it('返回音频语义编码与音乐理解结果', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app)
      .post('/api/analysis')
      .send({ mode: 'full', src_audio_path: '/data/song.mp3', vocal_language: 'zh' });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      mode: 'full',
      audioCodes: '<|audio_code_1|>',
      bpm: 96,
      keyScale: 'C Major',
      timeSignature: '4',
      duration: 12,
      genre: '民谣',
      caption: '温暖的独立民谣',
      lyrics: '[Verse 1]\n窗外的雨停了',
      language: 'zh',
    });

    const release = upstream.requests.find((entry) => entry.url.endsWith('/release_task'));
    const body = release?.json() as { full_analysis_only: boolean; extract_codes_only: boolean };
    expect(body.full_analysis_only).toBe(true);
    expect(body.extract_codes_only).toBe(false);
  });

  it('既没有上传文件也没有路径时返回 400', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app).post('/api/analysis').send({ mode: 'codes' });
    expect(response.status).toBe(400);
    expect(response.body.error.message).toContain('音频');
  });
});

describe('LoRA 训练与数据集', () => {
  it('状态、启动、停止与导出', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const status = await request(context.app).get('/api/training/status');
    expect(status.status).toBe(200);
    expect(status.body).toMatchObject({
      isTraining: true,
      currentStep: 120,
      currentEpoch: 3,
      currentLoss: 0.42,
      status: 'Training',
    });

    const started = await request(context.app)
      .post('/api/training/start')
      .send({ tensor_dir: '/data/tensors', lora_output_dir: '/data/lora_output' });
    expect(started.status).toBe(200);

    const stopped = await request(context.app).post('/api/training/stop').send({});
    expect(stopped.status).toBe(200);

    const exported = await request(context.app)
      .post('/api/training/export')
      .send({ export_path: '/data/adapters/out', lora_output_dir: '/data/lora_output' });
    expect(exported.status).toBe(200);
    expect(exported.body.exportPath).toBe('/data/adapters/out');
  });

  it('扫描数据集并启动预处理', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const scanned = await request(context.app)
      .post('/api/dataset/scan')
      .send({ audio_dir: '/data/songs', dataset_name: 'my_lora_dataset' });
    expect(scanned.status).toBe(200);
    expect(scanned.body.numSamples).toBe(8);
    expect(scanned.body.labeledCount).toBe(3);

    const preprocess = await request(context.app).post('/api/dataset/preprocess').send({ output_dir: '/data/tensors' });
    expect(preprocess.status).toBe(200);
    expect(preprocess.body.status).toBe('running');

    const status = await request(context.app).get('/api/dataset/preprocess/status');
    expect(status.status).toBe(200);
    expect(status.body.current).toBe(3);
  });
});

describe('质量评分与 LRC', () => {
  it('按任务输出调用上游评分接口', async () => {
    const upstream = await startFakeUpstream((req, res) => {
      const path = new URL(req.url, 'http://acestep.local').pathname;
      if (path === '/release_task') {
        sendJson(res, 200, envelope({ task_id: 'task-score', status: 'queued', queue_position: 0 }));
        return;
      }
      if (path === '/query_result') {
        const body = req.json() as { task_id_list: string[] };
        sendJson(
          res,
          200,
          envelope(
            body.task_id_list.map((taskId) => ({
              task_id: taskId,
              status: 1,
              result: JSON.stringify([
                {
                  file: '/tmp/api_audio/task-score_0.mp3',
                  status: 1,
                  create_time: 1_700_000_000,
                  prompt: 'lofi',
                  lyrics: '[Verse]\nhello',
                  metas: { bpm: 90, duration: 45, genres: '', keyscale: 'C Major', timesignature: '4' },
                },
              ]),
            })),
          ),
        );
        return;
      }
      if (path === '/v1/score') {
        sendJson(res, 200, envelope({ score: 0.82, scores: { caption: 0.9 }, report: 'ok' }));
        return;
      }
      if (path === '/v1/lrc') {
        sendJson(res, 200, envelope({ lrc_text: '[00:12.00]hello', success: true }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ detail: 'not found' }));
    });
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const created = await request(context.app)
      .post('/api/tasks')
      .send({ prompt: 'lofi', lyrics: '[Verse]\nhello', task_type: 'text2music' });
    expect(created.status).toBe(202);
    const taskId = created.body.taskId as string;

    const scored = await request(context.app).post('/api/score').send({ task_id: taskId });
    expect(scored.status).toBe(200);
    expect(scored.body.score).toBeCloseTo(0.82);

    const lrc = await request(context.app).post('/api/lrc').send({ task_id: taskId });
    expect(lrc.status).toBe(200);
    expect(lrc.body.lrc).toContain('hello');

    const scoreRequest = upstream.requests.find((entry) => entry.url.endsWith('/v1/score'));
    const scoreBody = scoreRequest?.json() as { audio_path: string };
    expect(scoreBody.audio_path).toBe('/tmp/api_audio/task-score_0.mp3');
  });

  it('任务不存在时返回 404', async () => {
    const upstream = await startFakeUpstream(createExtendedHandler());
    openUpstreams.push(upstream);
    const context = await createTestContext({ baseUrl: upstream.baseUrl });
    openContexts.push(context);

    const response = await request(context.app).post('/api/score').send({ task_id: 'missing-task' });
    expect(response.status).toBe(404);
  });
});

describe('C++ 后端不支持扩展能力', () => {
  it('返回 501 并说明原因', async () => {
    const context = await createCppTestContext({ port: 1 });
    openContexts.push(context);

    const lora = await request(context.app).get('/api/lora/status');
    expect(lora.status).toBe(501);
    expect(lora.body.error.message).toContain('C++ 推理后端');
    expect(lora.body.error.code).toBe('UNSUPPORTED_BACKEND');

    const analysis = await request(context.app).post('/api/analysis').send({ mode: 'codes', src_audio_path: '/tmp/a.mp3' });
    expect(analysis.status).toBe(501);

    const training = await request(context.app).get('/api/training/status');
    expect(training.status).toBe(501);

    const score = await request(context.app).post('/api/score').send({ task_id: 'any' });
    expect(score.status).toBe(501);
  });
});
