import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Express } from 'express';
import pino from 'pino';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCppServerCommand } from '../src/backends/index.js';
import { CppBackend } from '../src/backends/cpp/cppBackend.js';
import { CppServerClient } from '../src/backends/cpp/cppServerClient.js';
import { CppServerManager } from '../src/backends/cpp/cppServerManager.js';
import { loadConfig } from '../src/config.js';
import { createTaskSchema } from '../src/schemas/taskSchemas.js';
import { createStoredTask } from '../src/services/taskService.js';
import { FAKE_AUDIO_PREFIX, startFakeAceServer, type FakeAceServer, type FakeAceServerState } from './helpers/fakeAceServer.js';
import {
  binaryParser,
  createCppTestContext,
  createDataDir,
  createStore,
  testServerRoot,
  type TestContext,
} from './helpers/testApp.js';

const openServers: FakeAceServer[] = [];
const openContexts: TestContext[] = [];
const extraCleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
  await Promise.all(openServers.splice(0).map((server) => server.close()));
  await Promise.all(extraCleanup.splice(0).map((cleanup) => cleanup()));
});

async function setup(
  serverOverrides: Partial<FakeAceServerState> = {},
  options: { queueMaxSize?: number } = {},
): Promise<TestContext & { server: FakeAceServer }> {
  const server = await startFakeAceServer(serverOverrides);
  openServers.push(server);
  const context = await createCppTestContext({ port: server.port, ...options });
  openContexts.push(context);
  return { ...context, server };
}

async function waitForTask(app: Express, taskId: string, expected: 'succeeded' | 'failed'): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await request(app).post('/api/tasks/query').send({ taskIds: [taskId] });
    const task = response.body.tasks[0] as { status: string; error: string | null } | undefined;
    if (task?.status === expected) return task as Record<string, unknown>;
    if (task?.status === 'failed' && expected === 'succeeded') {
      throw new Error(`任务意外失败：${task.error}`);
    }
    await delay(50);
  }
  throw new Error('等待任务结束超时');
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function createManager(port: number, extraArgs: string[] = []): CppServerManager {
  const logger = pino({ level: 'silent' });
  const client = new CppServerClient({
    baseUrl: `http://127.0.0.1:${port}`,
    timeoutMs: 2_000,
    healthTimeoutMs: 1_000,
    logger,
  });
  const manager = new CppServerManager({
    command: {
      command: process.execPath,
      args: [join(testServerRoot, 'tests', 'fixtures', 'fake-ace-server.mjs'), '--port', String(port), ...extraArgs],
    },
    address: { host: '127.0.0.1', port },
    waitForHealth: () => client.health(),
    startupTimeoutMs: 10_000,
    pollIntervalMs: 100,
    logger,
  });
  extraCleanup.push(() => manager.stop());
  return manager;
}

describe('C++ 后端：文生音乐', () => {
  it('语言模型生成蓝图后合成，并保存音频', async () => {
    const { app, server } = await setup();

    const created = await request(app).post('/api/tasks').send({ prompt: 'lofi beat', batch_size: 1, thinking: true });
    expect(created.status).toBe(202);
    expect(created.body.status).toBe('queued');

    const task = await waitForTask(app, created.body.taskId as string, 'succeeded');
    const outputs = task.outputs as Array<Record<string, unknown>>;
    expect(outputs).toHaveLength(1);
    expect(outputs[0]?.prompt).toBe('lofi beat [enriched]');
    expect(outputs[0]?.lyrics).toBe('[Verse]\ngenerated lyrics');
    expect(outputs[0]?.metas).toEqual({ bpm: 120, duration: 60, genres: '', keyScale: 'C Major', timeSignature: '4' });
    expect(outputs[0]?.seedValue).toBe('1000');
    expect(outputs[0]?.ditModel).toBe('acestep-v15-turbo-Q8_0.gguf');
    expect(outputs[0]?.lmModel).toBe('acestep-5Hz-lm-0.6B-Q8_0.gguf');

    const paths = server.requests.map((entry) => entry.path);
    expect(paths).toContain('/lm');
    expect(paths).toContain('/synth');

    const lmRequest = server.requests.find((entry) => entry.path === '/lm')?.json() as Record<string, unknown>;
    expect(lmRequest.caption).toBe('lofi beat');
    expect(lmRequest.batch_size).toBe(1);

    const synthRequests = server.requests.find((entry) => entry.path === '/synth')?.json() as Array<Record<string, unknown>>;
    expect(synthRequests).toHaveLength(1);
    expect(synthRequests[0]?.audio_codes).toBe('1,2,3');

    const audioUrl = outputs[0]?.audioUrl as string;
    const audio = await request(app).get(audioUrl).buffer(true).parse(binaryParser);
    expect(audio.status).toBe(200);
    expect(audio.headers['content-type']).toBe('audio/mpeg');
    const audioBytes = audio.body as Buffer;
    expect(audioBytes.toString()).toBe(`${FAKE_AUDIO_PREFIX}0`);

    const partial = await request(app).get(audioUrl).set('Range', 'bytes=0-2').buffer(true).parse(binaryParser);
    expect(partial.status).toBe(206);
    expect(partial.headers['content-range']).toBe(`bytes 0-2/${audioBytes.length}`);
    expect((partial.body as Buffer).toString()).toBe('ID3');
  });

  it('批量结果（multipart/mixed）解析为多条输出，超过服务上限时截断', async () => {
    const { app, server } = await setup({ maxBatch: 2 });

    const created = await request(app).post('/api/tasks').send({ prompt: 'x', batch_size: 3 });
    const task = await waitForTask(app, created.body.taskId as string, 'succeeded');
    const outputs = task.outputs as Array<Record<string, unknown>>;

    expect(outputs).toHaveLength(2);
    expect(outputs[0]?.seedValue).toBe('1000');
    expect(outputs[1]?.seedValue).toBe('1001');
    expect(outputs[0]?.generationInfo).toContain('生成数量已按服务上限调整为 2');

    const synthRequests = server.requests.find((entry) => entry.path === '/synth')?.json() as unknown[];
    expect(synthRequests).toHaveLength(2);

    const first = await request(app).get(outputs[0]?.audioUrl as string).buffer(true).parse(binaryParser);
    const second = await request(app).get(outputs[1]?.audioUrl as string).buffer(true).parse(binaryParser);
    expect((first.body as Buffer).toString()).toBe(`${FAKE_AUDIO_PREFIX}0`);
    expect((second.body as Buffer).toString()).toBe(`${FAKE_AUDIO_PREFIX}1`);
  });

  it('关闭 thinking 时不调用语言模型，空歌词按无人声处理', async () => {
    const { app, server } = await setup();

    const created = await request(app).post('/api/tasks').send({ prompt: 'x', thinking: false, lyrics: '' });
    const task = await waitForTask(app, created.body.taskId as string, 'succeeded');
    const outputs = task.outputs as Array<Record<string, unknown>>;

    expect(server.requests.some((entry) => entry.path === '/lm')).toBe(false);
    const synthRequests = server.requests.find((entry) => entry.path === '/synth')?.json() as Array<Record<string, unknown>>;
    expect(synthRequests[0]?.lyrics).toBe('[Instrumental]');
    expect(synthRequests[0]?.audio_codes).toBe('');
    expect(outputs[0]?.generationInfo).toContain('纯 DiT');
  });

  it('语言模型未加载时自动改用纯 DiT 模式', async () => {
    const { app, server } = await setup({ lm: 'disabled' });

    const created = await request(app).post('/api/tasks').send({ prompt: 'x', thinking: true });
    const task = await waitForTask(app, created.body.taskId as string, 'succeeded');
    const outputs = task.outputs as Array<Record<string, unknown>>;

    expect(server.requests.some((entry) => entry.path === '/lm')).toBe(false);
    expect(outputs[0]?.generationInfo).toContain('语言模型未加载');
  });

  it('WAV 输出保存为 .wav 文件', async () => {
    const { app, store } = await setup();

    const created = await request(app).post('/api/tasks').send({ prompt: 'x', audio_format: 'wav' });
    const task = await waitForTask(app, created.body.taskId as string, 'succeeded');
    const outputs = task.outputs as Array<Record<string, unknown>>;

    const stored = store.get(created.body.taskId as string);
    expect(stored?.outputs[0]?.audioPath.endsWith('.wav')).toBe(true);

    const audio = await request(app).get(outputs[0]?.audioUrl as string).buffer(true).parse(binaryParser);
    expect(audio.headers['content-type']).toBe('audio/wav');
  });
});

describe('C++ 后端：音频编辑', () => {
  it('翻唱：源音频随请求转发，不经过语言模型', async () => {
    const { app, server } = await setup();

    const created = await request(app)
      .post('/api/tasks')
      .field('prompt', 'jazz piano cover')
      .field('task_type', 'cover')
      .field('audio_cover_strength', '0.4')
      .attach('src_audio', Buffer.from('source-bytes'), { filename: 'song.wav', contentType: 'audio/wav' });
    expect(created.status).toBe(202);

    const task = await waitForTask(app, created.body.taskId as string, 'succeeded');
    const outputs = task.outputs as Array<Record<string, unknown>>;
    expect(server.requests.some((entry) => entry.path === '/lm')).toBe(false);

    const synth = server.requests.find((entry) => entry.path === '/synth');
    const form = await synth!.form();
    const requestPart = JSON.parse(String(form.get('request'))) as Record<string, unknown>;
    expect(requestPart.caption).toBe('jazz piano cover');
    expect(requestPart.audio_cover_strength).toBe(0.4);
    expect(requestPart.repainting_start).toBe(-1);
    expect(requestPart.repainting_end).toBe(-1);
    expect(requestPart.lyrics).toBe('[Instrumental]');

    const audioPart = form.get('audio');
    expect(audioPart).toBeInstanceOf(File);
    expect((audioPart as File).name.endsWith('.wav')).toBe(true);

    const audio = await request(app).get(outputs[0]?.audioUrl as string).buffer(true).parse(binaryParser);
    expect((audio.body as Buffer).toString()).toContain('-src:source-bytes');
  });

  it('局部重绘与叠加音轨：参数正确映射', async () => {
    const { app, server } = await setup();

    const repaint = await request(app)
      .post('/api/tasks')
      .field('prompt', 'guitar solo')
      .field('task_type', 'repaint')
      .field('repainting_start', '10')
      .field('repainting_end', '20')
      .attach('src_audio', Buffer.from('a'), { filename: 'song.wav', contentType: 'audio/wav' });
    await waitForTask(app, repaint.body.taskId as string, 'succeeded');

    const lego = await request(app)
      .post('/api/tasks')
      .field('prompt', 'funk guitar')
      .field('task_type', 'lego')
      .field('track_name', 'drums')
      .attach('src_audio', Buffer.from('b'), { filename: 'song.mp3', contentType: 'audio/mpeg' });
    await waitForTask(app, lego.body.taskId as string, 'succeeded');

    const synthRequests = server.requests.filter((entry) => entry.path === '/synth');
    const repaintForm = await synthRequests[0]!.form();
    const repaintRequest = JSON.parse(String(repaintForm.get('request'))) as Record<string, unknown>;
    expect(repaintRequest.repainting_start).toBe(10);
    expect(repaintRequest.repainting_end).toBe(20);
    expect(repaintRequest.lego).toBe('');

    const legoForm = await synthRequests[1]!.form();
    const legoRequest = JSON.parse(String(legoForm.get('request'))) as Record<string, unknown>;
    expect(legoRequest.lego).toBe('drums');
  });

  it('不支持的能力在创建任务时被拒绝', async () => {
    const { app } = await setup();

    const extract = await request(app)
      .post('/api/tasks')
      .field('prompt', 'x')
      .field('task_type', 'extract')
      .field('track_name', 'vocals')
      .attach('src_audio', Buffer.from('a'), { filename: 'song.wav', contentType: 'audio/wav' });
    expect(extract.status).toBe(400);
    expect(extract.body.error.message).toContain('暂不支持音轨分离');

    const flac = await request(app).post('/api/tasks').send({ prompt: 'x', audio_format: 'flac' });
    expect(flac.status).toBe(400);
    expect(flac.body.error.message).toContain('只支持 MP3 和 WAV');

    const reference = await request(app)
      .post('/api/tasks')
      .field('prompt', 'x')
      .attach('reference_audio', Buffer.from('a'), { filename: 'ref.wav', contentType: 'audio/wav' });
    expect(reference.status).toBe(400);
    expect(reference.body.error.message).toContain('不支持参考音频');

    const serverPath = await request(app).post('/api/tasks').send({ prompt: 'x', task_type: 'cover', src_audio_path: 'audio/song.wav' });
    expect(serverPath.status).toBe(400);
    expect(serverPath.body.error.message).toContain('直接上传源音频');

    const noCaption = await request(app).post('/api/tasks').send({ lyrics: '[Verse]\nonly lyrics' });
    expect(noCaption.status).toBe(400);
    expect(noCaption.body.error.message).toContain('需要填写音乐描述');
  });
});

describe('C++ 后端：错误与队列', () => {
  it('合成失败时任务标记为失败并保留错误信息', async () => {
    const { app, server } = await setup();
    server.state.nextSynthError = 500;

    const created = await request(app).post('/api/tasks').send({ prompt: 'x' });
    const task = await waitForTask(app, created.body.taskId as string, 'failed');

    expect(task.error).toContain('HTTP 500');
    expect(task.outputs).toEqual([]);
  });

  it('语言模型管线缺失时任务失败', async () => {
    const { app, server } = await setup();
    server.state.nextLmError = 501;

    const created = await request(app).post('/api/tasks').send({ prompt: 'x' });
    const task = await waitForTask(app, created.body.taskId as string, 'failed');

    expect(task.error).toContain('未加载所需管线');
  });

  it('队列已满时返回 429', async () => {
    const { app } = await setup({ synthDelayMs: 300 }, { queueMaxSize: 1 });

    const first = await request(app).post('/api/tasks').send({ prompt: 'first' });
    expect(first.status).toBe(202);
    const second = await request(app).post('/api/tasks').send({ prompt: 'second' });
    expect(second.status).toBe(202);
    expect(second.body.queuePosition).toBe(1);
    const third = await request(app).post('/api/tasks').send({ prompt: 'third' });
    expect(third.status).toBe(429);
    expect(third.body.error.message).toContain('队列已满');

    await waitForTask(app, first.body.taskId as string, 'succeeded');
    await waitForTask(app, second.body.taskId as string, 'succeeded');
  });

  it('推理服务正忙（503）时自动重试', async () => {
    const server = await startFakeAceServer();
    openServers.push(server);
    server.state.nextSynthError = 503;

    const dataDir = await createDataDir();
    extraCleanup.push(() => rm(dataDir, { recursive: true, force: true }));
    const store = await createStore(dataDir, 50);
    const logger = pino({ level: 'silent' });
    const client = new CppServerClient({ baseUrl: server.baseUrl, timeoutMs: 5_000, healthTimeoutMs: 1_000, logger });
    const backend = new CppBackend({
      client,
      manager: null,
      store,
      logger,
      audioDir: join(dataDir, 'audio'),
      tempDir: join(dataDir, 'tmp'),
      maxQueueSize: 4,
      busyRetryCount: 2,
      busyRetryDelayMs: 10,
    });
    await backend.start();

    const input = createTaskSchema.parse({ prompt: 'x' });
    const task = await backend.createTask(input, undefined);

    let status = task.status;
    for (let attempt = 0; attempt < 100 && status !== 'succeeded' && status !== 'failed'; attempt += 1) {
      await delay(50);
      status = (await backend.queryTasks([task.taskId]))[0]?.status ?? status;
    }

    expect(status).toBe('succeeded');
    expect(server.requests.filter((entry) => entry.path === '/synth')).toHaveLength(2);
  });

  it('平台重启后，上次遗留的未完成任务标记为失败', async () => {
    const dataDir = await createDataDir();
    extraCleanup.push(() => rm(dataDir, { recursive: true, force: true }));
    const server = await startFakeAceServer();
    openServers.push(server);

    const first = await createCppTestContext({ port: server.port, dataDir });
    const input = createTaskSchema.parse({ prompt: 'interrupted' });
    await first.store.save(
      createStoredTask(input, undefined, { taskId: 'stale-task', status: 'queued', queuePosition: 1 }, Date.now()),
    );
    await first.store.flush();

    const second = await createCppTestContext({ port: server.port, dataDir });
    openContexts.push(second);

    const history = await request(second.app).get('/api/tasks');
    expect(history.body.tasks[0]).toMatchObject({ taskId: 'stale-task', status: 'failed' });
    expect(history.body.tasks[0].error).toContain('平台重启');
  });

  it('从历史删除任务时一并清理音频文件', async () => {
    const { app, store } = await setup();

    const created = await request(app).post('/api/tasks').send({ prompt: 'x' });
    const task = await waitForTask(app, created.body.taskId as string, 'succeeded');
    const outputs = task.outputs as Array<Record<string, unknown>>;
    const audioPath = store.get(created.body.taskId as string)?.outputs[0]?.audioPath;
    expect(audioPath !== undefined && existsSync(audioPath)).toBe(true);

    const removed = await request(app).delete(`/api/tasks/${created.body.taskId as string}`);
    expect(removed.status).toBe(204);
    expect(audioPath !== undefined && existsSync(audioPath)).toBe(false);
    expect((await request(app).get(outputs[0]?.audioUrl as string)).status).toBe(404);
  });
});

describe('C++ 后端：系统接口', () => {
  it('健康检查、模型、统计、润色与随机示例', async () => {
    const { app } = await setup();

    const health = await request(app).get('/api/health');
    expect(health.body.status).toBe('ok');
    expect(health.body.upstream).toMatchObject({
      reachable: true,
      backend: 'cpp',
      service: 'ace-server',
      modelsInitialized: true,
      llmInitialized: true,
      loadedModel: 'acestep-v15-turbo-Q8_0.gguf',
      loadedLmModel: 'acestep-5Hz-lm-0.6B-Q8_0.gguf',
    });

    const models = await request(app).get('/api/models');
    expect(models.body.models[0]).toMatchObject({
      name: 'acestep-v15-turbo-Q8_0.gguf',
      isDefault: true,
      isLoaded: true,
      supportedTaskTypes: ['text2music', 'cover', 'repaint'],
    });
    expect(models.body.lmModels[0]).toEqual({ name: 'acestep-5Hz-lm-0.6B-Q8_0.gguf', isLoaded: true });

    const switched = await request(app).post('/api/models/init').send({ model: 'acestep-v15-base' });
    expect(switched.status).toBe(400);
    expect(switched.body.error.message).toContain('不支持在线切换');

    const stats = await request(app).get('/api/stats');
    expect(stats.body).toMatchObject({ jobs: { total: 0, queued: 0, running: 0, succeeded: 0, failed: 0 }, queueSize: 0, queueMaxSize: 4 });

    const formatted = await request(app).post('/api/format').send({ prompt: 'pop', lyrics: '' });
    expect(formatted.body).toMatchObject({
      caption: 'pop [enriched]',
      lyrics: '[Verse]\ngenerated lyrics',
      bpm: 120,
      keyScale: 'C Major',
      timeSignature: '4',
      duration: 60,
      vocalLanguage: 'zh',
      engine: 'llm',
    });

    const simple = await request(app).post('/api/samples/random').send({ sampleType: 'simple_mode' });
    expect(simple.body.sampleType).toBe('simple_mode');
    expect(typeof simple.body.description).toBe('string');

    const custom = await request(app).post('/api/samples/random').send({ sampleType: 'custom_mode' });
    expect(custom.body.sampleType).toBe('custom_mode');
    expect(typeof custom.body.caption).toBe('string');
  });

  it('语言模型未加载时润色退回规则整理，随机示例仍可用', async () => {
    const { app } = await setup({ lm: 'disabled' });

    const formatted = await request(app).post('/api/format').send({ prompt: 'pop', lyrics: '[Verse 1]\n窗外的雨停了' });
    expect(formatted.status).toBe(200);
    expect(formatted.body.engine).toBe('rule');
    expect(formatted.body.caption).toBe('pop');
    expect(formatted.body.lyrics).toContain('窗外的雨停了');
    expect(formatted.body.note).toContain('规则整理');

    const health = await request(app).get('/api/health');
    expect(health.body.upstream.llmInitialized).toBe(false);

    const sample = await request(app).post('/api/samples/random').send({ sampleType: 'simple_mode' });
    expect(sample.status).toBe(200);
  });

  it('推理服务不可达时健康检查返回 degraded', async () => {
    const context = await createCppTestContext({ port: 1 });
    openContexts.push(context);

    const health = await request(context.app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('degraded');
    expect(health.body.upstream).toMatchObject({ reachable: false, backend: 'cpp' });
  });
});

describe('C++ 进程管理', () => {
  it('由 Node 拉起推理进程，等待就绪后可以停止', async () => {
    const port = await findFreePort();
    const manager = createManager(port, ['--unknown-option', 'ignored']);

    await manager.ensureRunning();
    expect(manager.isRunning()).toBe(true);

    const logger = pino({ level: 'silent' });
    const client = new CppServerClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 2_000, healthTimeoutMs: 1_000, logger });
    await expect(client.health()).resolves.toBeUndefined();

    await manager.stop();
    expect(manager.isRunning()).toBe(false);
  });

  it('进程崩溃后不再运行，下一次调用会重新拉起', async () => {
    const port = await findFreePort();
    const manager = createManager(port, ['--exit-after', '300']);

    await manager.ensureRunning();
    expect(manager.isRunning()).toBe(true);

    await delay(800);
    expect(manager.isRunning()).toBe(false);
    expect(manager.getLastExit()?.code).toBe(3);

    await manager.ensureRunning();
    expect(manager.isRunning()).toBe(true);
  });

  it('推理进程在合成阶段崩溃时，任务错误包含进程最后的原因输出', async () => {
    const port = await findFreePort();
    const manager = createManager(port, ['--crash-on-synth']);
    const logger = pino({ level: 'silent' });
    const client = new CppServerClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 2_000, healthTimeoutMs: 1_000, logger });

    const dataDir = await createDataDir();
    extraCleanup.push(() => rm(dataDir, { recursive: true, force: true }));
    const store = await createStore(dataDir, 50);
    const backend = new CppBackend({
      client,
      manager,
      store,
      logger,
      audioDir: join(dataDir, 'audio'),
      tempDir: join(dataDir, 'tmp'),
      maxQueueSize: 2,
    });
    await backend.start();

    const task = await backend.createTask(createTaskSchema.parse({ prompt: 'x' }), undefined);

    let status = task.status;
    let error: string | null = null;
    for (let attempt = 0; attempt < 100 && status !== 'succeeded' && status !== 'failed'; attempt += 1) {
      await delay(50);
      const state = (await backend.queryTasks([task.taskId]))[0];
      status = state?.status ?? status;
      error = state?.error ?? null;
    }

    expect(status).toBe('failed');
    expect(error).toContain('simulated out of device memory');
    expect(manager.isRunning()).toBe(false);
  });

  it('可执行文件不存在时给出明确错误', async () => {
    const port = await findFreePort();
    const logger = pino({ level: 'silent' });
    const client = new CppServerClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 1_000, healthTimeoutMs: 500, logger });
    const manager = new CppServerManager({
      command: { command: 'acestep-binary-that-does-not-exist', args: [] },
      address: { host: '127.0.0.1', port },
      waitForHealth: () => client.health(),
      startupTimeoutMs: 2_000,
      pollIntervalMs: 50,
      logger,
    });

    await expect(manager.ensureRunning()).rejects.toThrow('无法启动 C++ 推理进程');
    expect(manager.isRunning()).toBe(false);
  });

  it('端口被占用时在拉起进程前就报错', async () => {
    const port = await findFreePort();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', resolve));
    extraCleanup.push(
      () =>
        new Promise<void>((resolve) => {
          blocker.close(() => resolve());
        }),
    );

    const logger = pino({ level: 'silent' });
    const manager = new CppServerManager({
      command: { command: process.execPath, args: ['-e', 'process.exit(0)'] },
      address: { host: '127.0.0.1', port },
      waitForHealth: async () => undefined,
      startupTimeoutMs: 2_000,
      pollIntervalMs: 50,
      logger,
    });

    await expect(manager.ensureRunning()).rejects.toThrow('已被其他程序占用');
    expect(manager.isRunning()).toBe(false);
  });

  it('进程在启动阶段退出时报错', async () => {
    const port = await findFreePort();
    const logger = pino({ level: 'silent' });
    const client = new CppServerClient({ baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 1_000, healthTimeoutMs: 500, logger });
    const manager = new CppServerManager({
      command: { command: process.execPath, args: ['-e', 'process.exit(1)'] },
      address: { host: '127.0.0.1', port },
      waitForHealth: () => client.health(),
      startupTimeoutMs: 5_000,
      pollIntervalMs: 50,
      logger,
    });
    extraCleanup.push(() => manager.stop());

    await expect(manager.ensureRunning()).rejects.toThrow('在启动阶段退出');
  });
});

describe('C++ 后端配置', () => {
  const baseEnv = { INFERENCE_BACKEND: 'cpp', CPP_SERVER_BIN: 'tools/ace-server.exe' };

  it('默认使用 Python 后端', () => {
    expect(loadConfig({}).inference.backend).toBe('python');
  });

  it('自动拉起时必须指定可执行文件', () => {
    expect(() => loadConfig({ INFERENCE_BACKEND: 'cpp' })).toThrow(/CPP_SERVER_BIN/);
  });

  it('合成管线的三个模型必须同时配置', () => {
    expect(() => loadConfig({ ...baseEnv, CPP_DIT_MODEL: 'dit.gguf' })).toThrow(/CPP_EMBEDDING_MODEL/);
  });

  it('至少需要一组模型', () => {
    expect(() => loadConfig(baseEnv)).toThrow(/至少需要配置/);
  });

  it('外部管理进程时不需要可执行文件与模型', () => {
    const config = loadConfig({ INFERENCE_BACKEND: 'cpp', CPP_AUTO_START: 'false' });
    expect(config.cpp.autoStart).toBe(false);
    expect(config.cpp.baseUrl).toBe('http://127.0.0.1:8080');
  });

  it('模型路径相对模型目录解析，启动参数按 ace-server 的约定拼装', () => {
    const config = loadConfig({
      ...baseEnv,
      CPP_MODEL_DIR: 'models',
      CPP_LM_MODEL: 'lm.gguf',
      CPP_LM_MAX_SEQ: '4096',
      CPP_EMBEDDING_MODEL: 'emb.gguf',
      CPP_DIT_MODEL: 'dit.gguf',
      CPP_VAE_MODEL: 'vae.gguf',
      CPP_MAX_BATCH: '4',
      CPP_VAE_CHUNK: '128',
      CPP_EXTRA_ARGS: '--no-fa --clamp-fp16',
    });

    const command = buildCppServerCommand(config.cpp);
    expect(command.args).toEqual([
      '--host', '127.0.0.1',
      '--port', '8080',
      '--max-batch', '4',
      '--mp3-bitrate', '128',
      '--sleep', '0',
      '--lm', config.cpp.lmModel,
      '--max-seq', '4096',
      '--embedding', config.cpp.embeddingModel,
      '--dit', config.cpp.ditModel,
      '--vae', config.cpp.vaeModel,
      '--vae-chunk', '128',
      '--no-fa', '--clamp-fp16',
    ]);
    // 路径分隔符随系统变化，统一成 / 再比较
    expect(config.cpp.ditModel?.replace(/\\/g, '/').endsWith('models/dit.gguf')).toBe(true);
  });
});
