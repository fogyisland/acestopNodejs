import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { AceStepClient } from '../src/clients/acestepClient.js';
import { AppError } from '../src/errors.js';
import { envelope, sendJson, startFakeUpstream, type FakeUpstream } from './helpers/fakeUpstream.js';

const logger = pino({ level: 'silent' });

const openUpstreams: FakeUpstream[] = [];

async function startUpstream(handler: Parameters<typeof startFakeUpstream>[0]): Promise<FakeUpstream> {
  const upstream = await startFakeUpstream(handler);
  openUpstreams.push(upstream);
  return upstream;
}

function createClient(baseUrl: string, overrides: Partial<{ apiKey: string; timeoutMs: number }> = {}): AceStepClient {
  return new AceStepClient({
    baseUrl,
    apiKey: overrides.apiKey ?? '',
    timeoutMs: overrides.timeoutMs ?? 3_000,
    audioTimeoutMs: overrides.timeoutMs ?? 3_000,
    logger,
  });
}

afterEach(async () => {
  await Promise.all(openUpstreams.splice(0).map((upstream) => upstream.close()));
});

describe('AceStepClient', () => {
  it('配置 API Key 时发送 Authorization 请求头', async () => {
    const upstream = await startUpstream((request, response) => {
      if (request.url === '/v1/models') {
        sendJson(response, 200, envelope({ models: [{ name: 'acestep-v15-turbo', is_default: true }], default_model: 'acestep-v15-turbo' }));
        return;
      }
      sendJson(response, 404, { detail: 'not found' });
    });

    const client = createClient(upstream.baseUrl, { apiKey: 'secret-key' });
    const inventory = await client.listModels();

    expect(inventory.default_model).toBe('acestep-v15-turbo');
    expect(upstream.requests[0]?.headers.authorization).toBe('Bearer secret-key');
  });

  it('解包统一响应格式并返回 data', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 200, envelope({ status: 'ok', service: 'ACE-Step API', version: '1.0', models_initialized: true }));
    });

    const health = await createClient(upstream.baseUrl).health();
    expect(health.status).toBe('ok');
    expect(health.models_initialized).toBe(true);
  });

  it('上游返回业务错误码时映射为 502', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 200, envelope(null, 500, 'LLM not initialized'));
    });

    await expect(createClient(upstream.baseUrl).formatInput({ prompt: 'x' })).rejects.toMatchObject({
      statusCode: 502,
      code: 'UPSTREAM_ERROR',
      message: expect.stringContaining('LLM not initialized'),
    });
  });

  it('上游返回业务 400 时透传为 400', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 200, envelope(null, 400, 'slot 2 not available'));
    });

    await expect(createClient(upstream.baseUrl).initModel({ slot: 2 })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('上游返回 401 时提示检查 API Key', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 401, { detail: 'Invalid API key' });
    });

    const error = await createClient(upstream.baseUrl).stats().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(502);
    expect((error as AppError).message).toContain('ACESTEP_API_KEY');
  });

  it('上游队列已满（429）时透传为 429', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 429, { detail: 'Server busy: queue is full' });
    });

    await expect(createClient(upstream.baseUrl).releaseTask({ prompt: 'x' })).rejects.toMatchObject({ statusCode: 429 });
  });

  it('上游不可达时返回 UPSTREAM_UNAVAILABLE', async () => {
    const client = createClient('http://127.0.0.1:1');
    await expect(client.health()).rejects.toMatchObject({ statusCode: 502, code: 'UPSTREAM_UNAVAILABLE' });
  });

  it('上游超时返回 504', async () => {
    const upstream = await startUpstream(() => {
      // 故意不响应，触发客户端超时
    });

    await expect(createClient(upstream.baseUrl, { timeoutMs: 150 }).health()).rejects.toMatchObject({
      statusCode: 504,
      code: 'UPSTREAM_TIMEOUT',
    });
  });

  it('响应结构不符合预期时返回 502', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 200, { data: { task_id: 42 }, code: 200, error: null });
    });

    await expect(createClient(upstream.baseUrl).releaseTask({ prompt: 'x' })).rejects.toMatchObject({
      statusCode: 502,
      code: 'UPSTREAM_ERROR',
    });
  });

  it('没有上传文件时用 JSON 提交任务', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 200, envelope({ task_id: 'task-1', status: 'queued', queue_position: 1 }));
    });

    const release = await createClient(upstream.baseUrl).releaseTask({ prompt: 'lofi', thinking: true });
    expect(release.task_id).toBe('task-1');

    const request = upstream.requests[0];
    expect(request?.headers['content-type']).toContain('application/json');
    expect(request?.json()).toEqual({ prompt: 'lofi', thinking: true });
  });

  it('有上传文件时用 multipart 提交，字段与文件都正确转发', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(response, 200, envelope({ task_id: 'task-2', status: 'queued', queue_position: 1 }));
    });

    const client = createClient(upstream.baseUrl);
    await client.releaseTask(
      { prompt: 'remix', task_type: 'cover', thinking: false, track_classes: ['drums', 'bass'] },
      { sourceAudio: { buffer: Buffer.from('audio-bytes'), originalName: 'song.mp3', mimeType: 'audio/mpeg' } },
    );

    const request = upstream.requests[0];
    expect(request?.headers['content-type']).toContain('multipart/form-data');

    const form = await request!.form();
    expect(form.get('prompt')).toBe('remix');
    expect(form.get('task_type')).toBe('cover');
    expect(form.get('thinking')).toBe('false');
    expect(form.getAll('track_classes')).toEqual(['drums', 'bass']);

    const file = form.get('src_audio');
    expect(file).toBeInstanceOf(File);
    expect((file as File).name).toBe('song.mp3');
    expect(await (file as File).text()).toBe('audio-bytes');
  });

  it('批量查询任务结果', async () => {
    const upstream = await startUpstream((_request, response) => {
      sendJson(
        response,
        200,
        envelope([
          { task_id: 'a', status: 1, result: '[]' },
          { task_id: 'b', status: 0, result: '[]' },
        ]),
      );
    });

    const results = await createClient(upstream.baseUrl).queryResult(['a', 'b']);
    expect(results.map((item) => item.status)).toEqual([1, 0]);
    expect(upstream.requests[0]?.json()).toEqual({ task_id_list: ['a', 'b'] });
  });

  it('音频请求透传 Range 请求头', async () => {
    const upstream = await startUpstream((request, response) => {
      expect(request.url).toContain('path=%2Ftmp%2Fa.mp3');
      response.statusCode = 206;
      response.setHeader('Content-Type', 'audio/mpeg');
      response.setHeader('Content-Range', 'bytes 0-4/10');
      response.end('01234');
    });

    const response = await createClient(upstream.baseUrl).fetchAudio('/tmp/a.mp3', { range: 'bytes=0-4' });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-4/10');
    expect(await response.text()).toBe('01234');
    expect(upstream.requests[0]?.headers.range).toBe('bytes=0-4');
  });
});
