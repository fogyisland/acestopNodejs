import { z } from 'zod';

/** 歌词扩展 / 优化请求 */
export const lyricsRequestSchema = z.object({
  /** 音乐描述：写歌词时的依据 */
  prompt: z.string({ error: '请填写音乐描述' }).min(1, { error: '请填写音乐描述' }).max(20_000, { error: '音乐描述过长' }),
  /** 现有歌词草稿，可为空（为空表示从描述写一版新词） */
  lyrics: z.string({ error: '歌词必须是字符串' }).max(50_000, { error: '歌词过长' }).default(''),
  /** 人声语言，如 zh / en；留空表示不指定 */
  language: z.string({ error: '语言标记必须是字符串' }).max(32, { error: '语言标记过长' }).default(''),
  /** 目标时长（秒），影响建议的段落数 */
  duration: z.coerce
    .number({ error: '时长必须是数字' })
    .min(10, { error: '时长不能小于 10 秒' })
    .max(600, { error: '时长不能大于 600 秒' })
    .optional(),
  /** 期望的段落数 */
  sections: z.coerce
    .number({ error: '段落数必须是数字' })
    .int({ error: '段落数必须是整数' })
    .min(2, { error: '段落数不能小于 2' })
    .max(12, { error: '段落数不能大于 12' })
    .optional(),
  /** 处理方式：扩写、只整理、或两者都做 */
  style: z.enum(['expand', 'polish', 'both'], { error: 'style 只能是 expand、polish 或 both' }).default('both'),
});

export type LyricsRequest = z.infer<typeof lyricsRequestSchema>;

export type LyricsEngine = 'cloud' | 'llm' | 'rule';

export interface LyricsExpansionResult {
  lyrics: string;
  caption: string;
  bpm: number | null;
  keyScale: string;
  timeSignature: string;
  duration: number | null;
  vocalLanguage: string;
  engine: LyricsEngine;
  note: string;
}
