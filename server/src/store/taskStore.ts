import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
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

export interface ListTasksOptions {
  limit: number;
  offset: number;
}

export interface ListTasksResult {
  tasks: readonly StoredTask[];
  total: number;
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * 任务历史存储：内存 Map + JSON 文件持久化。
 * 音频通过不透明 ID 访问，ID 与上游文件路径的映射只保存在本地，不暴露给前端。
 */
export class TaskStore {
  private readonly filePath: string;
  private readonly limit: number;
  private readonly logger: Logger;
  private readonly tasks = new Map<string, StoredTask>();
  private readonly audioIdToPath = new Map<string, string>();
  private readonly pathToAudioId = new Map<string, string>();
  private writeQueue: Promise<void> = Promise.resolve();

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
    this.trimToLimit();
    this.rebuildAudioIndex();
    this.logger.info({ count: this.tasks.size, filePath: this.filePath }, '已加载任务历史');
  }

  list(options: ListTasksOptions): ListTasksResult {
    const ordered = [...this.tasks.values()].sort((left, right) => right.createdAt - left.createdAt);
    return {
      tasks: ordered.slice(options.offset, options.offset + options.limit),
      total: ordered.length,
    };
  }

  get(taskId: string): StoredTask | undefined {
    return this.tasks.get(taskId);
  }

  /** 全部任务（按创建时间倒序），供后端做统计与启动恢复 */
  all(): readonly StoredTask[] {
    return [...this.tasks.values()].sort((left, right) => right.createdAt - left.createdAt);
  }

  /** 各状态的任务数量 */
  summary(): { total: number; queued: number; running: number; succeeded: number; failed: number } {
    const counts = { total: this.tasks.size, queued: 0, running: 0, succeeded: 0, failed: 0 };
    for (const task of this.tasks.values()) {
      counts[task.status] += 1;
    }
    return counts;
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
    for (const task of tasks) {
      this.tasks.set(task.taskId, task);
    }
    this.trimToLimit();
    this.rebuildAudioIndex();
    await this.persistSafely();
  }

  /** 只更新内存状态（用于进度这类高频、无需落盘的字段） */
  update(task: StoredTask): void {
    this.tasks.set(task.taskId, task);
  }

  async remove(taskId: string): Promise<boolean> {
    const existed = this.tasks.delete(taskId);
    if (existed) {
      this.rebuildAudioIndex();
      await this.persistSafely();
    }
    return existed;
  }

  async clear(): Promise<void> {
    this.tasks.clear();
    this.rebuildAudioIndex();
    await this.persistSafely();
  }

  /** 等待所有排队中的写入完成（进程退出前调用） */
  async flush(): Promise<void> {
    await this.writeQueue;
  }

  private trimToLimit(): void {
    if (this.tasks.size <= this.limit) return;
    const oldestFirst = [...this.tasks.values()].sort((left, right) => left.createdAt - right.createdAt);
    const overflow = this.tasks.size - this.limit;
    for (const task of oldestFirst.slice(0, overflow)) {
      this.tasks.delete(task.taskId);
    }
  }

  private rebuildAudioIndex(): void {
    this.audioIdToPath.clear();
    this.pathToAudioId.clear();
    for (const task of this.tasks.values()) {
      for (const output of task.outputs) {
        this.audioIdToPath.set(output.audioId, output.audioPath);
        this.pathToAudioId.set(output.audioPath, output.audioId);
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

  private enqueuePersist(): Promise<void> {
    const next = this.writeQueue.then(() => this.writeSnapshot());
    this.writeQueue = next.catch(() => undefined);
    return next;
  }

  private async writeSnapshot(): Promise<void> {
    const snapshot = { version: 1, tasks: [...this.tasks.values()] };
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tempPath, JSON.stringify(snapshot), 'utf8');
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
