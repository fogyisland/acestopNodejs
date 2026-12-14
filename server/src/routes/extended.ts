import { extname } from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import type { InferenceBackend, ReleaseTaskFiles } from '../backends/types.js';
import { AppError } from '../errors.js';
import { parseBody } from '../middleware/validate.js';
import {
  analysisSchema,
  datasetLoadSchema,
  datasetPreprocessSchema,
  datasetScanSchema,
  loraLoadSchema,
  loraScaleSchema,
  loraToggleSchema,
  scoringSchema,
  tensorInfoSchema,
  trainingExportSchema,
  trainingStartSchema,
} from '../schemas/extendedSchemas.js';
import { mergeTaskState } from '../services/taskService.js';
import type { TaskStore } from '../store/taskStore.js';

const SUPPORTED_AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.opus', '.m4a', '.aac', '.webm']);

export interface ExtendedRouterDependencies {
  backend: InferenceBackend;
  store: TaskStore;
  maxUploadBytes: number;
}

function isSupportedAudioFile(file: Express.Multer.File): boolean {
  const extension = extname(file.originalname).toLowerCase();
  return file.mimetype.startsWith('audio/') || SUPPORTED_AUDIO_EXTENSIONS.has(extension);
}

/**
 * 扩展能力路由：LoRA 运行时、音频分析、LoRA 训练、质量评分与 LRC。
 *
 * 这些能力依赖 Python 后端（acestep-api）；C++ 后端会返回 501 并说明原因。
 */
export function createExtendedRouter(dependencies: ExtendedRouterDependencies): Router {
  const router = Router();
  const { backend, store, maxUploadBytes } = dependencies;

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxUploadBytes, files: 1, fields: 16 },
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

  /* ---------- LoRA 运行时适配器 ---------- */

  router.get('/lora/status', async (_req, res) => {
    assertSupported(backend.lora.supported, 'LoRA 运行时适配器');
    res.json(await backend.lora.status());
  });

  router.post('/lora/load', async (req, res) => {
    assertSupported(backend.lora.supported, 'LoRA 运行时适配器');
    const input = parseBody(loraLoadSchema, req.body, 'LoRA 参数校验失败');
    res.json(
      await backend.lora.load({ loraPath: input.lora_path, adapterName: input.adapter_name }),
    );
  });

  router.post('/lora/unload', async (_req, res) => {
    assertSupported(backend.lora.supported, 'LoRA 运行时适配器');
    res.json(await backend.lora.unload());
  });

  router.post('/lora/toggle', async (req, res) => {
    assertSupported(backend.lora.supported, 'LoRA 运行时适配器');
    const input = parseBody(loraToggleSchema, req.body, 'LoRA 参数校验失败');
    res.json(await backend.lora.toggle(input.use_lora));
  });

  router.post('/lora/scale', async (req, res) => {
    assertSupported(backend.lora.supported, 'LoRA 运行时适配器');
    const input = parseBody(loraScaleSchema, req.body, 'LoRA 参数校验失败');
    res.json(await backend.lora.setScale({ scale: input.scale, adapterName: input.adapter_name }));
  });

  /* ---------- 音频分析（LM Codes / 音乐理解） ---------- */

  router.post('/analysis', upload.single('audio'), async (req, res) => {
    assertSupported(backend.analysis.supported, '音频分析（LM Codes / 音乐理解）');
    const input = parseBody(analysisSchema, req.body, '音频分析参数校验失败');

    const files: ReleaseTaskFiles = {};
    if (req.file !== undefined) {
      files.sourceAudio = {
        buffer: req.file.buffer,
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
      };
    } else if (input.src_audio_path === undefined || input.src_audio_path.trim().length === 0) {
      throw AppError.badRequest('请上传要分析的音频，或提供推理服务上的音频路径');
    }

    const result = await backend.analysis.analyze(
      {
        mode: input.mode,
        vocalLanguage: input.vocal_language,
        srcAudioPath: input.src_audio_path,
      },
      Object.keys(files).length > 0 ? files : undefined,
    );
    res.json(result);
  });

  /* ---------- LoRA 训练 ---------- */

  router.get('/training/status', async (_req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    res.json(await backend.training.status());
  });

  router.post('/training/start', async (req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    const input = parseBody(trainingStartSchema, req.body, '训练参数校验失败');
    res.json(
      await backend.training.start({
        tensorDir: input.tensor_dir,
        loraRank: input.lora_rank,
        loraAlpha: input.lora_alpha,
        loraDropout: input.lora_dropout,
        learningRate: input.learning_rate,
        trainEpochs: input.train_epochs,
        trainBatchSize: input.train_batch_size,
        gradientAccumulation: input.gradient_accumulation,
        saveEveryNEpochs: input.save_every_n_epochs,
        trainingShift: input.training_shift,
        trainingSeed: input.training_seed,
        loraOutputDir: input.lora_output_dir,
        useFp8: input.use_fp8,
        gradientCheckpointing: input.gradient_checkpointing,
      }),
    );
  });

  router.post('/training/stop', async (_req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    res.json(await backend.training.stop());
  });

  router.post('/training/export', async (req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    const input = parseBody(trainingExportSchema, req.body, '导出参数校验失败');
    res.json(await backend.training.export({ exportPath: input.export_path, loraOutputDir: input.lora_output_dir }));
  });

  router.post('/training/tensor-info', async (req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    const input = parseBody(tensorInfoSchema, req.body, '张量目录校验失败');
    res.json(await backend.training.tensorInfo({ tensorDir: input.tensor_dir }));
  });

  /* ---------- 数据集 ---------- */

  router.post('/dataset/scan', async (req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    const input = parseBody(datasetScanSchema, req.body, '数据集参数校验失败');
    res.json(
      await backend.training.scanDataset({
        audioDir: input.audio_dir,
        datasetName: input.dataset_name,
        customTag: input.custom_tag,
        tagPosition: input.tag_position,
        allInstrumental: input.all_instrumental,
      }),
    );
  });

  router.post('/dataset/load', async (req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    const input = parseBody(datasetLoadSchema, req.body, '数据集参数校验失败');
    res.json(await backend.training.loadDataset({ datasetPath: input.dataset_path }));
  });

  router.post('/dataset/preprocess', async (req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    const input = parseBody(datasetPreprocessSchema, req.body, '预处理参数校验失败');
    res.json(
      await backend.training.preprocessDataset({
        audioDir: '',
        datasetName: '',
        customTag: '',
        allInstrumental: true,
        outputDir: input.output_dir,
      }),
    );
  });

  router.get('/dataset/preprocess/status', async (_req, res) => {
    assertSupported(backend.training.supported, 'LoRA 训练');
    res.json(await backend.training.preprocessStatus());
  });

  /* ---------- 质量评分与 LRC ---------- */

  router.post('/score', async (req, res) => {
    assertSupported(backend.scoring.supported, '质量评分');
    const input = parseBody(scoringSchema, req.body, '评分参数校验失败');
    const { audioPath, lyrics, duration } = await resolveOutput(backend, store, input.task_id, input.take_index);
    res.json(
      await backend.scoring.score({
        audioPath,
        lyrics,
        vocalLanguage: 'unknown',
        duration,
      }),
    );
  });

  router.post('/lrc', async (req, res) => {
    assertSupported(backend.scoring.supported, 'LRC 歌词时间戳');
    const input = parseBody(scoringSchema, req.body, 'LRC 参数校验失败');
    const { audioPath, lyrics, duration } = await resolveOutput(backend, store, input.task_id, input.take_index);
    res.json(
      await backend.scoring.lrc({
        audioPath,
        lyrics,
        vocalLanguage: 'unknown',
        duration,
      }),
    );
  });

  return router;
}

/** 能力不可用时给出明确原因，而不是让调用方看到"没有反应" */
function assertSupported(supported: boolean, feature: string): void {
  if (supported) return;
  throw new AppError(
    `C++ 推理后端（ace-server）不支持${feature}。该功能需要切换到 Python 后端（acestep-api）。`,
    501,
    'UNSUPPORTED_BACKEND',
  );
}

/**
 * 从任务历史里取出指定的那条输出，供评分与 LRC 使用。
 * 任务刚创建时前端可能还没轮询过，这里主动向推理服务同步一次状态。
 */
async function resolveOutput(
  backend: InferenceBackend,
  store: TaskStore,
  taskId: string,
  takeIndex: number,
): Promise<{ audioPath: string; lyrics: string; duration: number | null }> {
  let task = store.get(taskId);
  if (task === undefined) {
    throw AppError.notFound('任务不存在或已从历史中删除');
  }

  if (task.outputs.length === 0) {
    const states = await backend.queryTasks([taskId]);
    const state = states.find((item) => item.taskId === taskId);
    if (state !== undefined) {
      const merged = mergeTaskState(task, state, Date.now());
      if (merged !== null) {
        await store.saveMany([merged]);
        task = merged;
      }
    }
  }

  const output = task.outputs[takeIndex];
  if (output === undefined) {
    throw AppError.notFound(`任务还没有第 ${takeIndex + 1} 条输出，请等生成完成后再试`);
  }
  return {
    audioPath: output.audioPath,
    lyrics: output.lyrics.length > 0 ? output.lyrics : task.request.lyrics,
    duration: output.metas.duration,
  };
}
