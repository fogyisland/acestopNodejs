import { z } from 'zod';

/* ---------- LoRA 运行时 ---------- */

/** 加载 LoRA / LoKr 适配器 */
export const loraLoadSchema = z.object({
  /** 适配器目录或 safetensors 文件路径（推理服务所在机器的路径） */
  lora_path: z.string({ error: '请填写适配器路径' }).min(1, { error: '请填写适配器路径' }).max(1024),
  /** 多适配器模式下的适配器名 */
  adapter_name: z.string().max(128).optional(),
});

/** 启用或停用适配器 */
export const loraToggleSchema = z.object({
  use_lora: z.boolean({ error: 'use_lora 必须是布尔值' }),
});

/** 调整适配器强度 */
export const loraScaleSchema = z.object({
  scale: z.coerce.number({ error: '强度必须是数字' }).min(0, { error: '强度不能小于 0' }).max(1, { error: '强度不能大于 1' }),
  adapter_name: z.string().max(128).optional(),
});

/* ---------- 音频分析 ---------- */

/** 音频分析：LM Codes 与音乐理解 */
export const analysisSchema = z.object({
  /** codes 只提取音频语义编码，full 额外做音乐理解（需要语言模型） */
  mode: z.enum(['codes', 'full'], { error: 'mode 只能是 codes 或 full' }).default('full'),
  /** 人声语言 */
  vocal_language: z.string().max(32).optional(),
  /** 推理服务上的音频路径（不上传文件时使用） */
  src_audio_path: z.string().max(1024).optional(),
});

/* ---------- LoRA 训练 ---------- */

export const trainingStartSchema = z.object({
  tensor_dir: z.string({ error: '请填写张量目录' }).min(1, { error: '请填写张量目录' }).max(1024),
  lora_rank: z.coerce.number().int().min(1).max(256).default(64),
  lora_alpha: z.coerce.number().int().min(1).max(512).default(128),
  lora_dropout: z.coerce.number().min(0).max(1).default(0.1),
  learning_rate: z.coerce.number().gt(0).default(0.0001),
  train_epochs: z.coerce.number().int().min(1).max(1000).default(10),
  train_batch_size: z.coerce.number().int().min(1).max(64).default(1),
  gradient_accumulation: z.coerce.number().int().min(1).max(64).default(4),
  save_every_n_epochs: z.coerce.number().int().min(1).max(100).default(5),
  training_shift: z.coerce.number().min(0).max(10).default(3),
  training_seed: z.coerce.number().int().default(42),
  lora_output_dir: z.string({ error: '请填写训练输出目录' }).min(1, { error: '请填写训练输出目录' }).max(1024),
  use_fp8: z.coerce.boolean().default(false),
  gradient_checkpointing: z.coerce.boolean().default(false),
});

export const trainingExportSchema = z.object({
  export_path: z.string({ error: '请填写导出路径' }).min(1, { error: '请填写导出路径' }).max(1024),
  lora_output_dir: z.string({ error: '请填写训练输出目录' }).min(1, { error: '请填写训练输出目录' }).max(1024),
});

export const tensorInfoSchema = z.object({
  tensor_dir: z.string({ error: '请填写张量目录' }).min(1, { error: '请填写张量目录' }).max(1024),
});

/* ---------- 数据集 ---------- */

export const datasetScanSchema = z.object({
  audio_dir: z.string({ error: '请填写音频目录' }).min(1, { error: '请填写音频目录' }).max(1024),
  dataset_name: z.string({ error: '请填写数据集名称' }).min(1, { error: '请填写数据集名称' }).max(128).default('my_lora_dataset'),
  custom_tag: z.string().max(128).default(''),
  tag_position: z.enum(['prepend', 'append', 'replace']).default('replace'),
  all_instrumental: z.coerce.boolean().default(true),
});

export const datasetLoadSchema = z.object({
  dataset_path: z.string({ error: '请填写数据集 JSON 路径' }).min(1, { error: '请填写数据集 JSON 路径' }).max(1024),
});

export const datasetPreprocessSchema = z.object({
  output_dir: z.string({ error: '请填写预处理输出目录' }).min(1, { error: '请填写预处理输出目录' }).max(1024),
  skip_existing: z.coerce.boolean().default(true),
});

/* ---------- 评分与 LRC ---------- */

export const scoringSchema = z.object({
  task_id: z.string({ error: '请填写任务 ID' }).min(1, { error: '请填写任务 ID' }).max(64),
  /** 第几条输出，默认第一条 */
  take_index: z.coerce.number().int().min(0).default(0),
});

export type LoraLoadRequest = z.infer<typeof loraLoadSchema>;
export type LoraToggleRequest = z.infer<typeof loraToggleSchema>;
export type LoraScaleRequest = z.infer<typeof loraScaleSchema>;
export type AnalysisRequest = z.infer<typeof analysisSchema>;
export type TrainingStartRequest = z.infer<typeof trainingStartSchema>;
export type TrainingExportRequest = z.infer<typeof trainingExportSchema>;
export type TensorInfoRequest = z.infer<typeof tensorInfoSchema>;
export type DatasetScanRequest = z.infer<typeof datasetScanSchema>;
export type DatasetLoadRequest = z.infer<typeof datasetLoadSchema>;
export type DatasetPreprocessRequest = z.infer<typeof datasetPreprocessSchema>;
export type ScoringRequest = z.infer<typeof scoringSchema>;
