import { z } from 'zod';

/**
 * ace-server（C++ / GGML 推理服务）的请求与响应结构。
 * 字段与 src/request.h 的 AceRequest 一一对应；响应使用宽松对象，容忍上游新增字段。
 */

export const aceRequestSchema = z.looseObject({
  caption: z.string().default(''),
  lyrics: z.string().default(''),
  bpm: z.number().default(0),
  duration: z.number().default(0),
  keyscale: z.string().default(''),
  timesignature: z.string().default(''),
  vocal_language: z.string().default(''),
  batch_size: z.number().int().default(1),
  seed: z.number().default(-1),
  lm_temperature: z.number().default(0.85),
  lm_cfg_scale: z.number().default(2),
  lm_top_p: z.number().default(0.9),
  lm_top_k: z.number().default(0),
  lm_negative_prompt: z.string().default(''),
  use_cot_caption: z.boolean().default(true),
  audio_codes: z.string().default(''),
  inference_steps: z.number().int().default(0),
  guidance_scale: z.number().default(0),
  shift: z.number().default(0),
  audio_cover_strength: z.number().default(0.5),
  repainting_start: z.number().default(-1),
  repainting_end: z.number().default(-1),
  lego: z.string().default(''),
});

export type AceRequest = z.infer<typeof aceRequestSchema>;

export const pipelineStatusSchema = z.enum(['ok', 'sleeping', 'disabled']);

export const propsSchema = z.looseObject({
  status: z.looseObject({
    lm: pipelineStatusSchema,
    synth: pipelineStatusSchema,
  }),
  cli: z.looseObject({
    lm: z.string().default(''),
    embedding: z.string().default(''),
    dit: z.string().default(''),
    vae: z.string().default(''),
    lora: z.string().default(''),
    lora_scale: z.number().optional(),
    max_seq: z.number().optional(),
    max_batch: z.number().int().default(1),
    mp3_bitrate: z.number().optional(),
    vae_chunk: z.number().optional(),
    vae_overlap: z.number().optional(),
    sleep: z.number().optional(),
  }),
});

export type AceServerProps = z.infer<typeof propsSchema>;

export const healthSchema = z.looseObject({
  status: z.string(),
});
