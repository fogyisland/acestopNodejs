import { extname } from 'node:path';
import { Router, type Request } from 'express';
import multer from 'multer';
import type { Logger } from 'pino';
import type { InferenceBackend, ReleaseTaskFiles } from '../backends/types.js';
import { AppError } from '../errors.js';
import { parseBody, parseWith } from '../middleware/validate.js';
import { createTaskSchema, listTasksQuerySchema, queryTasksSchema, taskIdParamSchema } from '../schemas/taskSchemas.js';
import { mergeTaskState, toTaskView, toUnknownTaskView } from '../services/taskService.js';
import type { TaskStore } from '../store/taskStore.js';
import type { StoredTask, TaskView } from '../types/task.js';

const SUPPORTED_AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a', '.aac', '.webm']);
const MAX_FORM_FIELDS = 64;
const MAX_FIELD_SIZE_BYTES = 1_000_000;

export interface TasksRouterDependencies {
  backend: InferenceBackend;
  store: TaskStore;
  logger: Logger;
  maxUploadBytes: number;
}

interface UploadedFiles {
  referenceAudio: Express.Multer.File | undefined;
  sourceAudio: Express.Multer.File | undefined;
}

function isSupportedAudioFile(file: Express.Multer.File): boolean {
  const extension = extname(file.originalname).toLowerCase();
  return file.mimetype.startsWith('audio/') || SUPPORTED_AUDIO_EXTENSIONS.has(extension);
}

function readUploadedFiles(req: Request): UploadedFiles {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  return {
    referenceAudio: files?.reference_audio?.[0],
    sourceAudio: files?.src_audio?.[0],
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 输出是否发生变化：优先引用比较，其次结构比较，避免每轮轮询都 JSON.stringify */
function outputsDiffer(existing: readonly StoredTask['outputs'][number][], merged: readonly StoredTask['outputs'][number][]): boolean {
  if (existing === merged) return false;
  if (existing.length !== merged.length) return true;
  for (let index = 0; index < existing.length; index += 1) {
    const left = existing[index];
    const right = merged[index];
    if (left === right) continue;
    if (left === undefined || right === undefined) return true;
    if (
      left.index !== right.index ||
      left.audioId !== right.audioId ||
      left.audioPath !== right.audioPath ||
      left.status !== right.status ||
      left.createTime !== right.createTime ||
      left.prompt !== right.prompt ||
      left.lyrics !== right.lyrics ||
      left.generationInfo !== right.generationInfo ||
      left.seedValue !== right.seedValue ||
      left.lmModel !== right.lmModel ||
      left.ditModel !== right.ditModel ||
      left.metas.bpm !== right.metas.bpm ||
      left.metas.duration !== right.metas.duration ||
      left.metas.genres !== right.metas.genres ||
      left.metas.keyScale !== right.metas.keyScale ||
      left.metas.timeSignature !== right.metas.timeSignature
    ) {
      return true;
    }
  }
  return false;
}

/** 状态、错误或输出发生变化时才落盘；仅进度变化时只更新内存，避免轮询时频繁写文件 */
function hasDurableChange(existing: StoredTask | undefined, merged: StoredTask): boolean {
  if (existing === undefined) return true;
  if (existing.status !== merged.status || existing.error !== merged.error) return true;
  return outputsDiffer(existing.outputs, merged.outputs);
}

/** 列表摘要视图：保留展示需要的字段，裁掉歌词与 submitted lyrics 这类大文本（前端 summary=1 用） */
function toSummaryTaskView(task: StoredTask): TaskView {
  const view = toTaskView(task);
  return {
    ...view,
    request: { ...view.request, lyrics: view.request.lyrics.length > 0 ? view.request.lyrics.slice(0, 120) : '' },
    outputs: view.outputs.map((output) => ({
      ...output,
      lyrics: output.lyrics.length > 0 ? output.lyrics.slice(0, 120) : '',
    })),
  };
}

export function createTasksRouter(dependencies: TasksRouterDependencies): Router {
  const router = Router();
  const { backend, store, maxUploadBytes } = dependencies;

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: maxUploadBytes,
      files: 2,
      fields: MAX_FORM_FIELDS,
      fieldSize: MAX_FIELD_SIZE_BYTES,
    },
    fileFilter: (_req, file, callback) => {
      if (isSupportedAudioFile(file)) {
        callback(null, true);
        return;
      }
      callback(
        AppError.unsupportedMediaType(
          `不支持的音频文件类型：${file.originalname}（${file.mimetype || '未知类型'}）。请上传 mp3、wav、flac、ogg、opus、m4a 或 aac。`,
        ),
      );
    },
  });
  const uploadMiddleware = upload.fields([
    { name: 'reference_audio', maxCount: 1 },
    { name: 'src_audio', maxCount: 1 },
  ]);

  // 创建任务：JSON（纯文本参数）或 multipart（带音频上传）
  router.post('/', uploadMiddleware, async (req, res) => {
    const uploaded = readUploadedFiles(req);
    if (!isPlainObject(req.body)) {
      throw AppError.badRequest('请求体必须是 JSON 对象或 multipart 表单');
    }

    const input = parseWith(
      createTaskSchema,
      {
        ...req.body,
        reference_audio_uploaded: uploaded.referenceAudio !== undefined,
        src_audio_uploaded: uploaded.sourceAudio !== undefined,
      },
      '任务参数校验失败',
    );

    const files: ReleaseTaskFiles = {};
    if (uploaded.referenceAudio) {
      files.referenceAudio = {
        buffer: uploaded.referenceAudio.buffer,
        originalName: uploaded.referenceAudio.originalname,
        mimeType: uploaded.referenceAudio.mimetype,
      };
    }
    if (uploaded.sourceAudio) {
      files.sourceAudio = {
        buffer: uploaded.sourceAudio.buffer,
        originalName: uploaded.sourceAudio.originalname,
        mimeType: uploaded.sourceAudio.mimetype,
      };
    }

    const task = await backend.createTask(input, Object.keys(files).length > 0 ? files : undefined);
    res.status(202).location(`/api/tasks/${encodeURIComponent(task.taskId)}`).json(toTaskView(task));
  });

  // 批量查询任务进度：合并后端状态与本地历史
  router.post('/query', async (req, res) => {
    const { taskIds } = parseBody(queryTasksSchema, req.body, '任务 ID 列表校验失败');
    const uniqueIds = [...new Set(taskIds)];
    const states = await backend.queryTasks(uniqueIds);
    const now = Date.now();
    const statesById = new Map(states.map((state) => [state.taskId, state]));

    const views: TaskView[] = [];
    const toPersist: StoredTask[] = [];

    for (const taskId of uniqueIds) {
      const state = statesById.get(taskId);
      const existing = store.get(taskId);
      const merged = state === undefined ? null : mergeTaskState(existing, state, now);
      if (merged === null) {
        views.push(toUnknownTaskView(taskId, now));
        continue;
      }

      if (hasDurableChange(existing, merged)) {
        toPersist.push(merged);
      } else {
        store.update(merged);
      }
      views.push(toTaskView(merged));
    }

    await store.saveMany(toPersist);
    res.json({ tasks: views });
  });

  // 历史列表（按创建时间倒序）；summary=1 时裁剪长文本（歌词/描述），列表页用
  router.get('/', (req, res) => {
    const { limit, offset, summary } = parseWith(listTasksQuerySchema, req.query, '分页参数校验失败');
    const { tasks, total } = store.list({ limit, offset });
    // 历史列表与总数会随页面轮询变化，避免客户端拿到过期缓存
    res.setHeader('Cache-Control', 'no-store');
    const items = summary === '1' ? tasks.map(toSummaryTaskView) : tasks.map(toTaskView);
    res.json({ tasks: items, total, limit, offset });
  });

  // 轻量摘要：空闲心跳用，只返回 total、最新任务时间戳和进行中数量（不携带任务正文）
  router.get('/summary', (_req, res) => {
    const counts = store.summary();
    const latest = store.list({ limit: 1, offset: 0 }).tasks[0];
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      total: counts.total,
      latestUpdatedAt: latest?.updatedAt ?? 0,
      active: counts.queued + counts.running,
    });
  });

  router.get('/:taskId', (req, res) => {
    const { taskId } = parseWith(taskIdParamSchema, req.params, '任务 ID 校验失败');
    const task = store.get(taskId);
    if (task === undefined) {
      throw AppError.notFound('任务不存在或已从历史中删除');
    }
    res.json(toTaskView(task));
  });

  // 从历史中移除；C++ 后端会一并清理本地音频文件，Python 后端不删除推理服务上的文件
  router.delete('/:taskId', async (req, res) => {
    const { taskId } = parseWith(taskIdParamSchema, req.params, '任务 ID 校验失败');
    const task = store.get(taskId);
    if (task === undefined) {
      throw AppError.notFound('任务不存在或已从历史中删除');
    }
    await backend.releaseTaskOutputs?.(task);
    await store.remove(taskId);
    res.status(204).end();
  });

  router.delete('/', async (_req, res) => {
    if (backend.releaseTaskOutputs !== undefined) {
      for (const task of store.all()) {
        await backend.releaseTaskOutputs(task);
      }
    }
    await store.clear();
    res.status(204).end();
  });

  return router;
}
