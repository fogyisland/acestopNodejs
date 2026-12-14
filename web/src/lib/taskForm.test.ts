import { describe, expect, it } from 'vitest';
import type { FormatResponse, RandomSampleResponse, TaskRequestSummary } from '../api/types';
import {
  applyFormatResult,
  applyRandomSample,
  applyTaskRequest,
  buildTaskRequest,
  DEFAULT_TASK_FORM,
  type TaskFiles,
  type TaskFormState,
} from './taskForm';

const noFiles: TaskFiles = { referenceAudio: null, sourceAudio: null };
const sourceFile = new File(['audio'], 'song.mp3', { type: 'audio/mpeg' });

function form(overrides: Partial<TaskFormState> = {}): TaskFormState {
  return { ...DEFAULT_TASK_FORM, ...overrides };
}

function summary(overrides: Partial<TaskRequestSummary> = {}): TaskRequestSummary {
  return {
    taskType: 'text2music',
    prompt: '',
    lyrics: '',
    sampleQuery: '',
    model: '',
    thinking: true,
    batchSize: 2,
    audioDuration: null,
    audioFormat: 'mp3',
    hasReferenceAudio: false,
    hasSrcAudio: false,
    ...overrides,
  };
}

describe('buildTaskRequest', () => {
  it('一句话模式必须填写描述', () => {
    expect(buildTaskRequest(form({ mode: 'simple' }), noFiles).error).toBe('请先描述你想要的歌曲');

    const result = buildTaskRequest(form({ mode: 'simple', sampleQuery: '  a soft love song  ' }), noFiles);
    expect(result.error).toBeNull();
    expect(result.payload).toMatchObject({
      sample_mode: true,
      sample_query: 'a soft love song',
      thinking: true,
      audio_format: 'mp3',
      batch_size: 2,
    });
    expect(result.payload.prompt).toBeUndefined();
  });

  it('自定义模式需要描述或歌词', () => {
    expect(buildTaskRequest(form({ mode: 'custom' }), noFiles).error).toBe('请填写音乐描述或歌词');
    expect(buildTaskRequest(form({ mode: 'custom', lyrics: '[Verse]\nhi' }), noFiles).error).toBeNull();
  });

  it('把数字字符串转换为数字，空字段不提交', () => {
    const result = buildTaskRequest(
      form({ mode: 'custom', prompt: 'lofi', bpm: '90', audioDuration: '', keyScale: '  ' }),
      noFiles,
    );
    expect(result.payload.bpm).toBe(90);
    expect(result.payload.audio_duration).toBeUndefined();
    expect(result.payload.key_scale).toBeUndefined();
  });

  it('非法数字原样提交，交给网关给出明确错误', () => {
    const result = buildTaskRequest(form({ mode: 'custom', prompt: 'lofi', bpm: 'fast' }), noFiles);
    expect(result.payload.bpm).toBe('fast');
  });

  it('关闭随机种子时才提交 seed', () => {
    const random = buildTaskRequest(form({ mode: 'custom', prompt: 'x', seed: '42' }), noFiles);
    expect(random.payload.use_random_seed).toBe(true);
    expect(random.payload.seed).toBeUndefined();

    const fixed = buildTaskRequest(
      form({ mode: 'custom', prompt: 'x', useRandomSeed: false, seed: '42' }),
      noFiles,
    );
    expect(fixed.payload.use_random_seed).toBe(false);
    expect(fixed.payload.seed).toBe(42);
  });

  it('音频编辑模式必须上传源音频', () => {
    expect(buildTaskRequest(form({ mode: 'edit', taskType: 'cover', prompt: 'x' }), noFiles).error).toBe(
      '请先上传源音频',
    );
  });

  it('翻唱模式提交翻唱强度', () => {
    const result = buildTaskRequest(
      form({ mode: 'edit', taskType: 'cover', prompt: 'jazz', audioCoverStrength: '0.4' }),
      { referenceAudio: null, sourceAudio: sourceFile },
    );
    expect(result.error).toBeNull();
    expect(result.payload).toMatchObject({ task_type: 'cover', prompt: 'jazz', audio_cover_strength: 0.4 });
    expect(result.payload.thinking).toBeUndefined();
  });

  it('重绘模式提交时间范围', () => {
    const result = buildTaskRequest(
      form({ mode: 'edit', taskType: 'repaint', repaintingStart: '10', repaintingEnd: '20' }),
      { referenceAudio: null, sourceAudio: sourceFile },
    );
    expect(result.payload).toMatchObject({
      task_type: 'repaint',
      repainting_start: 10,
      repainting_end: 20,
      chunk_mask_mode: 'auto',
    });
  });

  it('分离与叠加模式需要音轨名称', () => {
    const extract = buildTaskRequest(
      form({ mode: 'edit', taskType: 'extract', trackName: 'drums' }),
      { referenceAudio: null, sourceAudio: sourceFile },
    );
    expect(extract.payload.track_name).toBe('drums');

    const missing = buildTaskRequest(
      form({ mode: 'edit', taskType: 'extract', trackName: '' }),
      { referenceAudio: null, sourceAudio: sourceFile },
    );
    expect(missing.error).toBe('请选择要处理的音轨');
  });

  it('补全模式需要至少一个音轨', () => {
    const empty = buildTaskRequest(
      form({ mode: 'edit', taskType: 'complete' }),
      { referenceAudio: null, sourceAudio: sourceFile },
    );
    expect(empty.error).toBe('请至少选择一个音轨');

    const result = buildTaskRequest(
      form({ mode: 'edit', taskType: 'complete', trackClasses: ['drums', 'bass'], prompt: 'funk' }),
      { referenceAudio: null, sourceAudio: sourceFile },
    );
    expect(result.payload.track_classes).toEqual(['drums', 'bass']);
    expect(result.payload.thinking).toBe(true);
  });
});

describe('applyTaskRequest', () => {
  it('一句话任务恢复为一句话模式', () => {
    const next = applyTaskRequest(form(), summary({ sampleQuery: 'jazz trio', model: 'acestep-v15-turbo' }));
    expect(next.mode).toBe('simple');
    expect(next.sampleQuery).toBe('jazz trio');
    expect(next.model).toBe('acestep-v15-turbo');
  });

  it('编辑任务恢复为音频编辑模式并保留任务类型', () => {
    const next = applyTaskRequest(form(), summary({ taskType: 'repaint', prompt: 'fix', batchSize: 4 }));
    expect(next.mode).toBe('edit');
    expect(next.taskType).toBe('repaint');
    expect(next.prompt).toBe('fix');
    expect(next.batchSize).toBe('4');
  });

  it('文生音乐任务恢复为自定义模式', () => {
    const next = applyTaskRequest(form(), summary({ prompt: 'lofi', lyrics: 'la', audioDuration: 90 }));
    expect(next.mode).toBe('custom');
    expect(next.prompt).toBe('lofi');
    expect(next.audioDuration).toBe('90');
  });
});

describe('applyRandomSample', () => {
  it('简单示例只填充描述', () => {
    const sample: RandomSampleResponse = {
      sampleType: 'simple_mode',
      description: 'a soft Bengali love song',
      instrumental: false,
      vocalLanguage: 'bn',
      think: null,
      caption: null,
      lyrics: null,
      bpm: null,
      duration: null,
      keyScale: null,
      timeSignature: null,
      language: null,
    };
    const next = applyRandomSample(form(), sample);
    expect(next.mode).toBe('simple');
    expect(next.sampleQuery).toBe('a soft Bengali love song');
    expect(next.vocalLanguage).toBe('bn');
  });

  it('自定义示例填充描述、歌词与元数据', () => {
    const sample: RandomSampleResponse = {
      sampleType: 'custom_mode',
      description: null,
      instrumental: null,
      vocalLanguage: null,
      think: true,
      caption: 'anime pop rock',
      lyrics: '[Verse 1]\nhello',
      bpm: 100,
      duration: 160,
      keyScale: 'B minor',
      timeSignature: '4',
      language: 'zh',
    };
    const next = applyRandomSample(form(), sample);
    expect(next.mode).toBe('custom');
    expect(next.prompt).toBe('anime pop rock');
    expect(next.bpm).toBe('100');
    expect(next.audioDuration).toBe('160');
    expect(next.keyScale).toBe('B minor');
    expect(next.vocalLanguage).toBe('zh');
  });
});

describe('applyFormatResult', () => {
  it('用润色结果覆盖描述与歌词', () => {
    const result: FormatResponse = {
      caption: 'enhanced caption',
      lyrics: 'formatted lyrics',
      bpm: 120,
      keyScale: 'C Major',
      timeSignature: '4',
      duration: 180,
      vocalLanguage: 'unknown',
    };
    const next = applyFormatResult(form({ mode: 'custom', prompt: 'pop', vocalLanguage: 'en' }), result);
    expect(next.prompt).toBe('enhanced caption');
    expect(next.lyrics).toBe('formatted lyrics');
    expect(next.bpm).toBe('120');
    expect(next.audioDuration).toBe('180');
    // unknown 表示模型未识别语言，保留用户原有选择
    expect(next.vocalLanguage).toBe('en');
  });
});
