import type { BackendRandomSample, ModelView } from '../backends/types.js';
import type { UpstreamModel, UpstreamRandomSample } from '../schemas/upstreamSchemas.js';

/** 把上游可能为字符串或数字的字段统一成数字 */
export function toNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function toModelView(model: UpstreamModel): ModelView {
  return {
    name: model.name,
    isDefault: model.is_default ?? false,
    isLoaded: model.is_loaded ?? false,
    supportedTaskTypes: model.supported_task_types ?? [],
  };
}

function readString(sample: UpstreamRandomSample, keys: string[]): string | null {
  for (const key of keys) {
    const value = sample[key];
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }
  return null;
}

function readNumber(sample: UpstreamRandomSample, keys: string[]): number | null {
  for (const key of keys) {
    const value = toNumberOrNull(sample[key]);
    if (value !== null) return value;
  }
  return null;
}

function readBoolean(sample: UpstreamRandomSample, keys: string[]): boolean | null {
  for (const key of keys) {
    const value = sample[key];
    if (typeof value === 'boolean') return value;
  }
  return null;
}

/** 上游示例字段名不统一（simple_mode 与 custom_mode 不同），这里归一化为平台自己的结构 */
export function normalizeRandomSample(
  sampleType: 'simple_mode' | 'custom_mode',
  sample: UpstreamRandomSample,
): BackendRandomSample {
  return {
    sampleType,
    description: readString(sample, ['description', 'query', 'sample_query']),
    instrumental: readBoolean(sample, ['instrumental']),
    vocalLanguage: readString(sample, ['vocal_language', 'language']),
    think: readBoolean(sample, ['think', 'thinking']),
    caption: readString(sample, ['caption', 'prompt']),
    lyrics: readString(sample, ['lyrics']),
    bpm: readNumber(sample, ['bpm']),
    duration: readNumber(sample, ['duration', 'audio_duration']),
    keyScale: readString(sample, ['keyscale', 'key_scale', 'key']),
    timeSignature: readString(sample, ['timesignature', 'time_signature']),
    language: readString(sample, ['language', 'vocal_language']),
  };
}
