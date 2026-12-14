import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TaskStore } from '../src/store/taskStore.js';
import type { StoredTask } from '../src/types/task.js';

const serverRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const logger = pino({ level: 'silent' });

function createTask(taskId: string, createdAt: number, audioPath?: string): StoredTask {
  return {
    taskId,
    createdAt,
    updatedAt: createdAt,
    status: 'succeeded',
    queuePosition: null,
    stage: null,
    progress: 1,
    request: {
      taskType: 'text2music',
      prompt: `prompt-${taskId}`,
      lyrics: '',
      sampleQuery: '',
      model: '',
      thinking: false,
      batchSize: null,
      audioDuration: null,
      audioFormat: null,
      hasReferenceAudio: false,
      hasSrcAudio: false,
    },
    outputs: audioPath
      ? [
          {
            index: 0,
            audioId: `audio-${taskId}`,
            audioPath,
            status: 1,
            createTime: 0,
            prompt: '',
            lyrics: '',
            metas: { bpm: null, duration: null, genres: '', keyScale: '', timeSignature: '' },
            generationInfo: '',
            seedValue: '',
            lmModel: '',
            ditModel: '',
          },
        ]
      : [],
    error: null,
  };
}

describe('TaskStore', () => {
  let dataDir: string;
  let filePath: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(serverRoot, '.test-tmp-'));
    filePath = join(dataDir, 'tasks.json');
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('保存后可以从磁盘重新加载', async () => {
    const store = new TaskStore({ filePath, limit: 10, logger });
    await store.init();
    await store.save(createTask('task-1', 1_000, '/tmp/api_audio/a.mp3'));

    const snapshot = JSON.parse(await readFile(filePath, 'utf8')) as { version: number; tasks: StoredTask[] };
    expect(snapshot.version).toBe(1);
    expect(snapshot.tasks).toHaveLength(1);

    const reloaded = new TaskStore({ filePath, limit: 10, logger });
    await reloaded.init();
    expect(reloaded.get('task-1')?.request.prompt).toBe('prompt-task-1');
    expect(reloaded.getAudioPath('audio-task-1')).toBe('/tmp/api_audio/a.mp3');
  });

  it('按创建时间倒序分页', async () => {
    const store = new TaskStore({ filePath, limit: 10, logger });
    await store.init();
    await store.saveMany([createTask('old', 1_000), createTask('new', 3_000), createTask('mid', 2_000)]);

    const firstPage = store.list({ limit: 2, offset: 0 });
    expect(firstPage.total).toBe(3);
    expect(firstPage.tasks.map((task) => task.taskId)).toEqual(['new', 'mid']);

    const secondPage = store.list({ limit: 2, offset: 2 });
    expect(secondPage.tasks.map((task) => task.taskId)).toEqual(['old']);
  });

  it('超过上限时丢弃最旧的任务', async () => {
    const store = new TaskStore({ filePath, limit: 2, logger });
    await store.init();
    await store.saveMany([createTask('a', 1_000), createTask('b', 2_000), createTask('c', 3_000)]);

    expect(store.list({ limit: 10, offset: 0 }).tasks.map((task) => task.taskId)).toEqual(['c', 'b']);
    expect(store.get('a')).toBeUndefined();
  });

  it('同一路径返回稳定的音频 ID，删除任务后音频不可访问', async () => {
    const store = new TaskStore({ filePath, limit: 10, logger });
    await store.init();

    const firstId = store.resolveAudioId('/tmp/api_audio/a.mp3');
    const secondId = store.resolveAudioId('/tmp/api_audio/a.mp3');
    expect(secondId).toBe(firstId);
    expect(store.resolveAudioId('/tmp/api_audio/b.mp3')).not.toBe(firstId);

    // 索引以已保存的任务为准：任务里的 audioId 才能解析到路径
    await store.save(createTask('task-1', 1_000, '/tmp/api_audio/a.mp3'));
    expect(store.getAudioPath('audio-task-1')).toBe('/tmp/api_audio/a.mp3');
    expect(store.getAudioPath(firstId)).toBeUndefined();

    expect(await store.remove('task-1')).toBe(true);
    expect(await store.remove('task-1')).toBe(false);
    expect(store.getAudioPath('audio-task-1')).toBeUndefined();
  });

  it('清空历史后磁盘文件也被更新', async () => {
    const store = new TaskStore({ filePath, limit: 10, logger });
    await store.init();
    await store.save(createTask('task-1', 1_000));
    await store.clear();

    const snapshot = JSON.parse(await readFile(filePath, 'utf8')) as { tasks: StoredTask[] };
    expect(snapshot.tasks).toEqual([]);
  });

  it('文件损坏时备份并从空历史开始', async () => {
    await writeFile(filePath, '{"version":1,"tasks":[{"taskId":', 'utf8');

    const store = new TaskStore({ filePath, limit: 10, logger });
    await store.init();

    expect(store.list({ limit: 10, offset: 0 }).total).toBe(0);
    const files = await readdir(dataDir);
    expect(files.some((name) => name.startsWith('tasks.json.corrupt-'))).toBe(true);
  });

  it('文件不存在时正常启动', async () => {
    const store = new TaskStore({ filePath, limit: 10, logger });
    await expect(store.init()).resolves.toBeUndefined();
    expect(store.list({ limit: 10, offset: 0 }).total).toBe(0);
  });
});
