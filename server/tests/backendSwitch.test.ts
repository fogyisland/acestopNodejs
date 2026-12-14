import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeAceServer, type FakeAceServer } from './helpers/fakeAceServer.js';
import { createCppTestContext, type TestContext } from './helpers/testApp.js';

const openAceServers: FakeAceServer[] = [];
const openContexts: TestContext[] = [];

afterEach(async () => {
  await Promise.all(openContexts.splice(0).map((context) => context.cleanup()));
  await Promise.all(openAceServers.splice(0).map((server) => server.close()));
});

describe('推理后端切换', () => {
  it('查询当前后端与健康状态', async () => {
    const aceServer = await startFakeAceServer({});
    openAceServers.push(aceServer);
    const context = await createCppTestContext({ port: aceServer.port });
    openContexts.push(context);

    const response = await request(context.app).get('/api/backends');
    expect(response.status).toBe(200);
    expect(response.body.current).toBe('cpp');
    expect(response.body.health.reachable).toBe(true);
    expect(response.body.busy).toBe(false);
  });

  it('在 python 与 cpp 之间来回切换', async () => {
    const aceServer = await startFakeAceServer({});
    openAceServers.push(aceServer);
    const context = await createCppTestContext({ port: aceServer.port });
    openContexts.push(context);

    const toPython = await request(context.app).post('/api/backends/switch').send({ backend: 'python' });
    expect(toPython.status).toBe(200);
    expect(toPython.body.current).toBe('python');
    expect(toPython.body.changed).toBe(true);

    const toCpp = await request(context.app).post('/api/backends/switch').send({ backend: 'cpp' });
    expect(toCpp.status).toBe(200);
    expect(toCpp.body.current).toBe('cpp');
    expect(toCpp.body.health.reachable).toBe(true);
  });

  it('切到当前后端时不重建', async () => {
    const aceServer = await startFakeAceServer({});
    openAceServers.push(aceServer);
    const context = await createCppTestContext({ port: aceServer.port });
    openContexts.push(context);

    const response = await request(context.app).post('/api/backends/switch').send({ backend: 'cpp' });
    expect(response.status).toBe(200);
    expect(response.body.changed).toBe(false);
    expect(response.body.current).toBe('cpp');
  });

  it('有任务在生成时拒绝切换', async () => {
    const aceServer = await startFakeAceServer({});
    openAceServers.push(aceServer);
    const context = await createCppTestContext({ port: aceServer.port });
    openContexts.push(context);

    // C++ 后端的任务在网关本地排队，提交后就是排队状态
    const created = await request(context.app)
      .post('/api/tasks')
      .send({ prompt: 'lofi', lyrics: '[Verse]\nhello', task_type: 'text2music' });
    expect(created.status).toBe(202);

    const busy = await request(context.app).get('/api/backends');
    expect(busy.body.busy).toBe(true);

    const response = await request(context.app).post('/api/backends/switch').send({ backend: 'python' });
    expect(response.status).toBe(409);
    expect(response.body.error.message).toContain('任务');
  });

  it('后端名不合法时返回中文提示', async () => {
    const aceServer = await startFakeAceServer({});
    openAceServers.push(aceServer);
    const context = await createCppTestContext({ port: aceServer.port });
    openContexts.push(context);

    const response = await request(context.app).post('/api/backends/switch').send({ backend: 'rust' });
    expect(response.status).toBe(400);
    expect(response.body.error.message).toContain('后端');
  });
});
