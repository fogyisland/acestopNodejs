import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { StoredTask } from '../types/task.js';

const outputSchema = z.looseObject({
  index: z.number().int(),
  audioId: z.string().min(1),
  audioPath: z.string().min(1),
  status: z.number(),
  createTime: z.number(),
  prompt: z.string(),
  lyrics: z.string(),
  metas: z.looseObject({
    bpm: z.number().nullable(),
    duration: z.number().nullable(),
    genres: z.string(),
    keyScale: z.string(),
    timeSignature: z.string(),
  }),
  generationInfo: z.string(),
  seedValue: z.string(),
  lmModel: z.string(),
  ditModel: z.string(),
});

const requestSummarySchema = z.looseObject({
  taskType: z.string(),
  prompt: z.string(),
  lyrics: z.string(),
  sampleQuery: z.string(),
  model: z.string(),
  thinking: z.boolean(),
  batchSize: z.number().nullable(),
  audioDuration: z.number().nullable(),
  audioFormat: z.string().nullable(),
  hasReferenceAudio: z.boolean(),
  hasSrcAudio: z.boolean(),
});

const taskSchema = z.looseObject({
  taskId: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed']),
  queuePosition: z.number().nullable(),
  stage: z.string().nullable(),
  progress: z.number().nullable(),
  request: requestSummarySchema,
  outputs: z.array(outputSchema),
  error: z.string().nullable(),
});

const storeFileSchema = z.looseObject({
  version: z.literal(1),
  tasks: z.array(taskSchema),
});

export interface TaskStoreOptions {
  filePath: string;
  limit: number;
  logger: Logger;
}

/** 写盘防抖：把同一批（如轮询里多条任务同时完成）变更合并成一次写盘 */
const WRITE_DEBOUNCE_MS = 50;

export interface ListTasksOptions {
  limit: number;
  offset: number;
}

export interface ListTasksResult {
  tasks: readonly StoredTask[];
  total: number;
}

export interface TaskSummary {
  total: number;
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * 任务历史存储：内存 Map + JSON 文件持久化。
 * 音频通过不透明 ID 访问，ID 与上游文件路径的映射只保存在本地，不暴露给前端。
 *
 * 性能约定：
 * - 音频索引按任务增量维护，避免每次写入都全量重建；
 * - 排序结果与状态统计带缓存，轮询列表时不再重复排序；
 * - 磁盘快照合并写入：写入期间产生的新变更会合并到下一次快照，避免连续写文件。
 */
export class TaskStore {
  private readonly filePath: string;
  private readonly limit: number;
  private readonly logger: Logger;
  private readonly tasks = new Map<string, StoredTask>();
  private readonly audioIdToPath = new Map<string, string>();
  private readonly pathToAudioId = new Map<string, string>();

  /** 按创建时间倒序缓存的 taskId 列表；变更时置空 */
  private orderedIds: string[] | null = null;
  private summaryCache: TaskSummary | null = null;

  private mutationVersion = 0;
  private writePromise: Promise<void> | null = null;

  constructor(options: TaskStoreOptions) {
    this.filePath = options.filePath;
    this.limit = options.limit;
    this.logger = options.logger;
  }

  /** 启动时加载历史；文件不存在属正常情况，文件损坏时备份后从空历史开始 */
  async init(): Promise<void> {
    let content: string;
    try {
      content = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (isNotFoundError(error)) {
        this.logger.info({ filePath: this.filePath }, '未找到任务历史文件，从空历史开始');
        return;
      }
      this.logger.error({ err: error, filePath: this.filePath }, '读取任务历史失败，从空历史开始');
      return;
    }

    let parsed: z.infer<typeof storeFileSchema>;
    try {
      parsed = storeFileSchema.parse(JSON.parse(content));
    } catch (error) {
      await this.backupCorruptFile();
      this.logger.error({ err: error, filePath: this.filePath }, '任务历史文件损坏，已备份并从空历史开始');
      return;
    }

    for (const task of parsed.tasks) {
      this.tasks.set(task.taskId, task);
    }
    this.trimLoadedToLimit();
    this.rebuildAudioIndex();
    this.invalidateCaches();
    this.logger.info({ count: this.tasks.size, filePath: this.filePath }, '已加载任务历史');
  }

  list(options: ListTasksOptions): ListTasksResult {
    const ids = this.getOrderedIds();
    const start = Math.max(0, options.offset);
    const end = Math.min(ids.length, start + options.limit);
    const tasks: StoredTask[] = [];
    for (let index = start; index < end; index += 1) {
      const task = this.tasks.get(ids[index] ?? '');
      if (task !== undefined) tasks.push(task);
    }
    return { tasks, total: ids.length };
  }

  get(taskId: string): StoredTask | undefined {
    return this.tasks.get(taskId);
  }

  /** 全部任务（按创建时间倒序），供后端做统计与启动恢复 */
  all(): readonly StoredTask[] {
    const tasks: StoredTask[] = [];
    for (const id of this.getOrderedIds()) {
      const task = this.tasks.get(id);
      if (task !== undefined) tasks.push(task);
    }
    return tasks;
  }

  /** 各状态的任务数量 */
  summary(): TaskSummary {
    if (this.summaryCache !== null) return { ...this.summaryCache };
    const counts: TaskSummary = { total: this.tasks.size, queued: 0, running: 0, succeeded: 0, failed: 0 };
    for (const task of this.tasks.values()) {
      counts[task.status] += 1;
    }
    this.summaryCache = counts;
    return { ...counts };
  }

  getAudioPath(audioId: string): string | undefined {
    return this.audioIdToPath.get(audioId);
  }

  /** 同一路径始终返回同一个音频 ID，保证多次查询结果里的音频地址稳定 */
  resolveAudioId(audioPath: string): string {
    const existing = this.pathToAudioId.get(audioPath);
    if (existing !== undefined) return existing;

    const audioId = randomUUID();
    this.pathToAudioId.set(audioPath, audioId);
    this.audioIdToPath.set(audioId, audioPath);
    return audioId;
  }

  /** 写入或更新任务并持久化 */
  async save(task: StoredTask): Promise<void> {
    await this.saveMany([task]);
  }

  /** 批量写入并只落盘一次，避免轮询时逐条写文件 */
  async saveMany(tasks: readonly StoredTask[]): Promise<void> {
    if (tasks.length === 0) return;
    let touched = false;
    let orderChanged = false;
    let summaryChanged = false;

    for (const task of tasks) {
      const previous = this.tasks.get(task.taskId);
      if (previous === task) continue;
      touched = true;
      if (previous === undefined) {
        orderChanged = true;
        summaryChanged = true;
      } else {
        if (previous.createdAt !== task.createdAt) orderChanged = true;
        if (previous.status !== task.status) summaryChanged = true;
        this.unindexOutputs(previous);
      }
      this.tasks.set(task.taskId, task);
      this.indexOutputs(task);
    }

    if (!touched) return;
    if (this.trimToLimit()) {
      orderChanged = true;
      summaryChanged = true;
    }
    if (orderChanged) this.orderedIds = null;
    if (summaryChanged) this.summaryCache = null;
    await this.persistSafely();
  }

  /** 只更新内存状态（用于进度这类高频、无需落盘的字段） */
  update(task: StoredTask): void {
    const previous = this.tasks.get(task.taskId);
    if (previous === undefined) {
      this.tasks.set(task.taskId, task);
      this.indexOutputs(task);
      this.orderedIds = null;
      this.summaryCache = null;
      return;
    }
    if (previous === task) return;
    if (previous.createdAt !== task.createdAt) this.orderedIds = null;
    if (previous.status !== task.status) this.summaryCache = null;
    if (previous.outputs !== task.outputs) {
      this.unindexOutputs(previous);
      this.indexOutputs(task);
    }
    this.tasks.set(task.taskId, task);
  }

  async remove(taskId: string): Promise<boolean> {
    const existing = this.tasks.get(taskId);
    if (existing === undefined) return false;
    this.tasks.delete(taskId);
    this.unindexOutputs(existing);
    this.orderedIds = null;
    this.summaryCache = null;
    await this.persistSafely();
    return true;
  }

  async clear(): Promise<void> {
    this.tasks.clear();
    this.audioIdToPath.clear();
    this.pathToAudioId.clear();
    this.orderedIds = null;
    this.summaryCache = null;
    await this.persistSafely();
  }

  /** 等待所有排队中的写入完成（进程退出前调用） */
  async flush(): Promise<void> {
    if (this.writePromise === null) return;
    await this.writePromise.catch(() => undefined);
  }

  private invalidateCaches(): void {
    this.orderedIds = null;
    this.summaryCache = null;
  }

  private getOrderedIds(): readonly string[] {
    if (this.orderedIds === null) {
      const sorted = [...this.tasks.values()].sort((left, right) => right.createdAt - left.createdAt);
      this.orderedIds = sorted.map((task) => task.taskId);
    }
    return this.orderedIds;
  }

  /** 启动加载时裁剪超限记录：索引随后会统一重建 */
  private trimLoadedToLimit(): void {
    if (this.tasks.size <= this.limit) return;
    const oldestFirst = [...this.tasks.values()].sort((left, right) => left.createdAt - right.createdAt);
    const overflow = this.tasks.size - this.limit;
    for (const task of oldestFirst.slice(0, overflow)) {
      this.tasks.delete(task.taskId);
    }
  }

  /** 写入新任务后裁剪超限记录；返回是否发生了删除 */
  private trimToLimit(): boolean {
    if (this.tasks.size <= this.limit) return false;
    const oldestFirst = [...this.tasks.values()].sort((left, right) => left.createdAt - right.createdAt);
    const overflow = this.tasks.size - this.limit;
    for (const task of oldestFirst.slice(0, overflow)) {
      this.tasks.delete(task.taskId);
      this.unindexOutputs(task);
    }
    return true;
  }

  private rebuildAudioIndex(): void {
    this.audioIdToPath.clear();
    this.pathToAudioId.clear();
    for (const task of this.tasks.values()) {
      this.indexOutputs(task);
    }
  }

  private indexOutputs(task: StoredTask): void {
    for (const output of task.outputs) {
      const previousId = this.pathToAudioId.get(output.audioPath);
      if (previousId !== undefined && previousId !== output.audioId) {
        this.audioIdToPath.delete(previousId);
      }
      this.pathToAudioId.set(output.audioPath, output.audioId);
      this.audioIdToPath.set(output.audioId, output.audioPath);
    }
  }

  private unindexOutputs(task: StoredTask): void {
    for (const output of task.outputs) {
      if (this.audioIdToPath.get(output.audioId) === output.audioPath) {
        this.audioIdToPath.delete(output.audioId);
      }
      if (this.pathToAudioId.get(output.audioPath) === output.audioId) {
        this.pathToAudioId.delete(output.audioPath);
      }
    }
  }

  private async persistSafely(): Promise<void> {
    try {
      await this.enqueuePersist();
    } catch (error) {
      this.logger.error({ err: error, filePath: this.filePath }, '保存任务历史失败');
    }
  }

  /**
   * 合并连续写入：同一时间只跑一个写循环，循环结束前若又有新变更，
   * 会再写一次最新快照，所有等待者共享同一个写入 Promise。
   * 首次写入延迟 WRITE_DEBOUNCE_MS 合并突发变更（例如一次轮询里多条任务结束），
   * 等待期间继续累积 mutationVersion，减少同一时刻写盘次数。
   */
  private enqueuePersist(): Promise<void> {
    this.mutationVersion += 1;
    if (this.writePromise === null) {
      this.writePromise = this.drainWrites().finally(() => {
        this.writePromise = null;
      });
    }
    return this.writePromise;
  }

  private async drainWrites(): Promise<void> {
    // 防抖：等一小段时间把同一批变更合并成一次快照
    await delay(WRITE_DEBOUNCE_MS);
    let writtenVersion = 0;
    while (writtenVersion < this.mutationVersion) {
      const version = this.mutationVersion;
      await this.writeSnapshot();
      writtenVersion = version;
    }
  }

  private async writeSnapshot(): Promise<void> {
    // 序列化与写盘解耦：临时文件名带版本号，避免并发覆盖；JSON.stringify 仍只做一次
    const snapshot = { version: 1, tasks: [...this.tasks.values()] };
    const content = JSON.stringify(snapshot);
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, this.filePath);
  }

  private async backupCorruptFile(): Promise<void> {
    const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
    try {
      await rename(this.filePath, backupPath);
      this.logger.warn({ backupPath }, '已备份损坏的任务历史文件');
    } catch (error) {
      this.logger.error({ err: error, filePath: this.filePath }, '备份损坏的任务历史文件失败');
    }
  }
}
