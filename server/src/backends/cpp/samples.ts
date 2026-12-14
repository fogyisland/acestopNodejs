import type { BackendRandomSample, RandomSampleType } from '../types.js';

interface SimpleSample {
  description: string;
  vocalLanguage: string;
}

interface CustomSample {
  think: boolean;
  caption: string;
  lyrics: string;
  bpm: number;
  duration: number;
  keyScale: string;
  timeSignature: string;
  language: string;
}

const SIMPLE_SAMPLES: SimpleSample[] = [
  { description: 'a soft Bengali love song for a quiet evening', vocalLanguage: 'bn' },
  { description: '轻快的电子舞曲，厚重的低音和明亮的合成器', vocalLanguage: 'zh' },
  { description: 'melancholic indie folk with acoustic guitar and a gentle female vocal', vocalLanguage: 'en' },
  { description: 'jazz trio playing in a smoky bar, brushed drums and walking bass', vocalLanguage: 'en' },
  { description: '安静的夜晚，一首柔和的钢琴 lo-fi', vocalLanguage: 'zh' },
  { description: 'upbeat funk with slap bass, wah guitar and a tight horn section', vocalLanguage: 'en' },
  { description: 'cinematic orchestral theme that builds from solo strings to full orchestra', vocalLanguage: 'en' },
];

const CUSTOM_SAMPLES: CustomSample[] = [
  {
    think: true,
    caption:
      'An explosive, high-energy pop-rock track with an anime theme song feel. Catchy synth brass over a driving rock beat, punchy drums and a solid bassline, with a powerful clear male vocal.',
    lyrics: '[Verse 1]\n天亮之前出发\n把昨天甩在身后\n\n[Chorus]\n我们还年轻\n没有什么能阻挡',
    bpm: 168,
    duration: 120,
    keyScale: 'E minor',
    timeSignature: '4',
    language: 'zh',
  },
  {
    think: true,
    caption:
      'Warm lo-fi hip hop with dusty vinyl crackle, mellow Rhodes piano chords, soft boom-bap drums and a relaxed late-night groove.',
    lyrics: '[Intro]\n\n[Verse 1]\nRain on the window\nCoffee going cold\n\n[Outro]',
    bpm: 82,
    duration: 90,
    keyScale: 'C Major',
    timeSignature: '4',
    language: 'en',
  },
  {
    think: true,
    caption:
      'Bright acoustic pop with fingerpicked guitar, hand claps, glockenspiel and a cheerful female vocal, perfect for a sunny morning.',
    lyrics: '[Verse 1]\n推开窗\n风很轻\n\n[Chorus]\n今天也是好天气',
    bpm: 112,
    duration: 100,
    keyScale: 'G Major',
    timeSignature: '4',
    language: 'zh',
  },
];

function pickRandom<T>(items: T[]): T {
  const index = Math.floor(Math.random() * items.length);
  const item = items[index];
  if (item === undefined) {
    throw new Error('示例列表为空');
  }
  return item;
}

/**
 * C++ 推理服务没有随机示例接口，由平台内置一组示例，
 * 让界面的“随机示例”按钮在两种后端下行为一致。
 */
export function getBuiltinRandomSample(sampleType: RandomSampleType): BackendRandomSample {
  const empty: BackendRandomSample = {
    sampleType,
    description: null,
    instrumental: null,
    vocalLanguage: null,
    think: null,
    caption: null,
    lyrics: null,
    bpm: null,
    duration: null,
    keyScale: null,
    timeSignature: null,
    language: null,
  };

  if (sampleType === 'simple_mode') {
    const sample = pickRandom(SIMPLE_SAMPLES);
    return { ...empty, description: sample.description, instrumental: false, vocalLanguage: sample.vocalLanguage };
  }

  const sample = pickRandom(CUSTOM_SAMPLES);
  return {
    ...empty,
    think: sample.think,
    caption: sample.caption,
    lyrics: sample.lyrics,
    bpm: sample.bpm,
    duration: sample.duration,
    keyScale: sample.keyScale,
    timeSignature: sample.timeSignature,
    language: sample.language,
  };
}
