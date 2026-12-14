import { describe, expect, it } from 'vitest';
import {
  buildUpstreamFormatPayload,
  buildUpstreamTaskPayload,
  createTaskSchema,
  formatInputSchema,
  initModelSchema,
  queryTasksSchema,
} from '../src/schemas/taskSchemas.js';

function issuesOf(input: unknown): string[] {
  const result = createTaskSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

describe('createTaskSchema', () => {
  it('接受只填写音乐描述的文生音乐任务', () => {
    const result = createTaskSchema.parse({ prompt: '  mellow lo-fi hiphop  ' });
    expect(result.prompt).toBe('mellow lo-fi hiphop');
    expect(result.task_type).toBe('text2music');
  });

  it('文生音乐缺少描述、歌词和一句话需求时被拒绝', () => {
    const issues = issuesOf({});
    expect(issues).toContain('prompt: 请至少填写音乐描述、歌词或一句话需求中的一项');
  });

  it('一句话需求可以单独提交', () => {
    const result = createTaskSchema.parse({ sample_query: 'a soft Bengali love song' });
    expect(result.sample_query).toBe('a soft Bengali love song');
  });

  it('编辑类任务必须提供源音频', () => {
    expect(issuesOf({ prompt: 'remix', task_type: 'cover' })).toContain(
      'src_audio: 该任务类型需要源音频：请上传文件，或填写 src_audio_path',
    );
    expect(issuesOf({ prompt: 'remix', task_type: 'cover', src_audio_uploaded: true })).toEqual([]);
    expect(issuesOf({ prompt: 'remix', task_type: 'cover', src_audio_path: 'audio/song.mp3' })).toEqual([]);
  });

  it('拒绝绝对路径和包含 .. 的音频路径', () => {
    const absolute = issuesOf({ prompt: 'x', task_type: 'cover', src_audio_path: '/etc/passwd' });
    expect(absolute.some((issue) => issue.startsWith('src_audio_path:'))).toBe(true);

    const traversal = issuesOf({ prompt: 'x', task_type: 'cover', src_audio_path: '../../secret.mp3' });
    expect(traversal.some((issue) => issue.startsWith('src_audio_path:'))).toBe(true);
  });

  it('重绘结束时间必须大于开始时间', () => {
    const issues = issuesOf({
      prompt: 'x',
      task_type: 'repaint',
      src_audio_uploaded: true,
      repainting_start: 20,
      repainting_end: 10,
    });
    expect(issues).toContain('repainting_end: 重绘结束时间必须大于开始时间（-1 表示直到音频结尾）');

    const untilEnd = createTaskSchema.safeParse({
      prompt: 'x',
      task_type: 'repaint',
      src_audio_uploaded: true,
      repainting_start: 20,
      repainting_end: -1,
    });
    expect(untilEnd.success).toBe(true);
  });

  it('把表单字符串转换为正确的布尔值和数字', () => {
    const result = createTaskSchema.parse({
      prompt: 'x',
      thinking: 'true',
      use_random_seed: 'false',
      seed: '12345',
      bpm: '120',
      batch_size: '4',
      audio_duration: '90.5',
    });
    expect(result.thinking).toBe(true);
    expect(result.use_random_seed).toBe(false);
    expect(result.seed).toBe(12_345);
    expect(result.bpm).toBe(120);
    expect(result.batch_size).toBe(4);
    expect(result.audio_duration).toBe(90.5);
  });

  it('字符串 "false" 不会被误判为 true', () => {
    const result = createTaskSchema.parse({ prompt: 'x', thinking: 'false', use_format: '0' });
    expect(result.thinking).toBe(false);
    expect(result.use_format).toBe(false);
  });

  it('空字符串视为未提供', () => {
    const result = createTaskSchema.parse({ prompt: 'x', lyrics: '   ', bpm: '', key_scale: '' });
    expect(result.lyrics).toBeUndefined();
    expect(result.bpm).toBeUndefined();
    expect(result.key_scale).toBeUndefined();
  });

  it('枚举字段的空字符串视为未提供', () => {
    const result = createTaskSchema.parse({
      prompt: 'x',
      task_type: '',
      audio_format: '',
      infer_method: '',
      timesteps: '',
    });
    expect(result.task_type).toBe('text2music');
    expect(result.audio_format).toBeUndefined();
    expect(result.infer_method).toBeUndefined();
    expect(result.timesteps).toBeUndefined();
  });

  it('校验数值范围与枚举', () => {
    expect(issuesOf({ prompt: 'x', bpm: 500 }).some((issue) => issue.startsWith('bpm:'))).toBe(true);
    expect(issuesOf({ prompt: 'x', audio_duration: 5 }).some((issue) => issue.startsWith('audio_duration:'))).toBe(true);
    expect(issuesOf({ prompt: 'x', batch_size: 9 }).some((issue) => issue.startsWith('batch_size:'))).toBe(true);
    expect(issuesOf({ prompt: 'x', audio_format: 'ogg' }).some((issue) => issue.startsWith('audio_format:'))).toBe(true);
    expect(issuesOf({ prompt: 'x', task_type: 'unknown' }).some((issue) => issue.startsWith('task_type:'))).toBe(true);
    expect(issuesOf({ prompt: 'x', timesteps: 'abc' }).some((issue) => issue.startsWith('timesteps:'))).toBe(true);
  });

  it('关闭随机种子时必须提供 seed', () => {
    expect(issuesOf({ prompt: 'x', use_random_seed: false })).toContain('seed: 关闭随机种子时必须指定 seed');
  });

  it('CFG 区间结束比例不能小于开始比例', () => {
    const issues = issuesOf({ prompt: 'x', cfg_interval_start: 0.8, cfg_interval_end: 0.2 });
    expect(issues).toContain('cfg_interval_end: CFG 结束比例不能小于开始比例');
  });
});

describe('buildUpstreamTaskPayload', () => {
  it('剔除内部字段和未提供的字段', () => {
    const input = createTaskSchema.parse({ prompt: 'x', reference_audio_uploaded: true });
    const payload = buildUpstreamTaskPayload(input, { hasReferenceUpload: true, hasSourceUpload: false });
    expect(payload).toEqual({ prompt: 'x', task_type: 'text2music' });
  });

  it('上传文件时忽略同名路径参数', () => {
    const input = createTaskSchema.parse({
      prompt: 'x',
      task_type: 'cover',
      src_audio_path: 'audio/song.mp3',
      src_audio_uploaded: true,
    });
    const payload = buildUpstreamTaskPayload(input, { hasReferenceUpload: false, hasSourceUpload: true });
    expect(payload.src_audio_path).toBeUndefined();
    expect(payload.task_type).toBe('cover');
  });
});

describe('queryTasksSchema', () => {
  it('要求至少一个任务 ID', () => {
    expect(queryTasksSchema.safeParse({ taskIds: [] }).success).toBe(false);
    expect(queryTasksSchema.safeParse({ taskIds: ['a'] }).success).toBe(true);
  });
});

describe('formatInputSchema', () => {
  it('描述和歌词都为空时被拒绝', () => {
    const result = formatInputSchema.safeParse({ prompt: '  ', lyrics: '' });
    expect(result.success).toBe(false);
  });

  it('转换为上游 param_obj 字段名', () => {
    const input = formatInputSchema.parse({
      prompt: 'pop rock',
      lyrics: 'hello',
      metadata: { duration: 180, bpm: 120, keyScale: 'C Major', timeSignature: '4', language: 'en' },
    });
    const payload = buildUpstreamFormatPayload(input);
    expect(payload.temperature).toBe(0.85);
    expect(JSON.parse(String(payload.param_obj))).toEqual({
      duration: 180,
      bpm: 120,
      key: 'C Major',
      time_signature: '4',
      language: 'en',
    });
  });
});

describe('initModelSchema', () => {
  it('校验槽位范围与模型名', () => {
    expect(initModelSchema.safeParse({ model: 'acestep-v15-base', slot: 2 }).success).toBe(true);
    expect(initModelSchema.safeParse({ slot: 4 }).success).toBe(false);
    expect(initModelSchema.safeParse({ model: 'bad model!' }).success).toBe(false);
  });
});
