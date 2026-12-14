import { z } from 'zod';
import { AppError } from '../errors.js';
import type { LyricsRequest } from '../schemas/lyricsSchemas.js';
import type { FormatInputRequest } from '../schemas/taskSchemas.js';

/** 云端模型返回的歌词结果 */
export const cloudLyricsSchema = z.looseObject({
  caption: z.string().default(''),
  lyrics: z.string().default(''),
  bpm: z.number().nullish(),
  keyScale: z.string().nullish(),
  timeSignature: z.string().nullish(),
  duration: z.number().nullish(),
  vocalLanguage: z.string().nullish(),
});

export type CloudLyrics = z.infer<typeof cloudLyricsSchema>;

export const SYSTEM_PROMPT = `你是一位专业的作词人与音乐制作人。用户会给出音乐描述和可能存在的歌词草稿，你要写出或优化一版可以直接用于 AI 作曲的歌词。

输出要求：
1. 只输出一个 JSON 对象，不要输出解释文字，也不要用 Markdown 代码块包裹。
2. JSON 字段：
   - caption：一句话音乐描述（风格、乐器、情绪、人声），供生成模型使用。
   - lyrics：完整歌词。用 [Intro]、[Verse 1]、[Chorus]、[Bridge]、[Outro] 这类段落标签分行，段落之间空一行。
   - bpm：整数或 null；keyScale：如 "C Major" 或 null；timeSignature："4" 这类拍号或 null。
   - duration：目标时长（秒）或 null；vocalLanguage：语言代码，如 zh、en。
3. 歌词里不要出现制作信息（作者、编曲、混音等），也不要写括号注释。
4. 段落数量和时长要符合用户给的要求；没有指定时按常见歌曲结构安排。
5. 保留草稿里已有的句子、意象和押韵，除非与描述冲突；草稿为空时从描述出发创作。`;

/** 组装给云端模型的用户消息 */
export function buildLyricsUserMessage(input: LyricsRequest): string {
  const language = input.language.length > 0 ? input.language : '与描述一致';
  const duration = input.duration === undefined ? '未指定' : `${input.duration} 秒`;
  const sections = input.sections === undefined ? '按常见歌曲结构' : `${input.sections} 段`;
  const style =
    input.style === 'expand' ? '在保留草稿的基础上扩写' : input.style === 'polish' ? '只优化润色，不新增段落' : '先优化润色，再按结构扩写';

  const draft = input.lyrics.trim().length > 0 ? input.lyrics.trim() : '（没有草稿，请从描述出发创作）';

  return [
    `音乐描述：${input.prompt}`,
    '',
    `已有歌词草稿：`,
    draft,
    '',
    `人声语言：${language}`,
    `目标时长：${duration}`,
    `段落数量：${sections}`,
    `处理方式：${style}`,
    '',
    '请按要求输出 JSON。',
  ].join('\n');
}

/** 润色（/api/format）用的系统提示词：只优化，不新增段落 */
export const POLISH_SYSTEM_PROMPT = `你是一位专业的作词人与音乐制作人。用户会给出音乐描述和歌词草稿，你要把它们润色成一版更准确、更适合 AI 作曲的参数。

输出要求：
1. 只输出一个 JSON 对象，不要输出解释文字，也不要用 Markdown 代码块包裹。
2. JSON 字段：
   - caption：一句话音乐描述（风格、乐器、情绪、人声），供生成模型使用。
   - lyrics：润色后的歌词，保留原有的段落标签与内容，不新增段落。
   - bpm：整数或 null；keyScale：如 "C Major" 或 null；timeSignature："4" 这类拍号或 null。
   - duration：目标时长（秒）或 null；vocalLanguage：语言代码，如 zh、en。
3. 只做优化：修正措辞、统一段落格式、保留用户的意图和已有句子。`;

/** 组装润色请求的用户消息 */
export function buildPolishUserMessage(input: FormatInputRequest): string {
  const metadata = input.metadata;
  const lines = [
    `音乐描述：${input.prompt.trim().length > 0 ? input.prompt.trim() : '（未填写）'}`,
    '',
    '已有歌词草稿：',
    input.lyrics.trim().length > 0 ? input.lyrics.trim() : '（没有草稿，请根据描述补一版歌词）',
    '',
    `人声语言：${metadata?.language ?? '与描述一致'}`,
    `目标时长：${metadata?.duration ?? '未指定'}`,
    `速度：${metadata?.bpm ?? '未指定'}`,
    `调性：${metadata?.keyScale ?? '未指定'}`,
    `拍号：${metadata?.timeSignature ?? '未指定'}`,
    '',
    '请按要求输出 JSON。',
  ];
  return lines.join('\n');
}

/** 从模型输出里取出 JSON 对象：容忍代码块包裹和前后多余文字 */
export function parseCloudLyrics(content: string): CloudLyrics {
  const withoutFence = content.replace(/```(?:json)?/gi, '').trim();
  const start = withoutFence.indexOf('{');
  const end = withoutFence.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new AppError('云端模型返回的内容无法解析为 JSON', 502, 'UPSTREAM_ERROR');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutFence.slice(start, end + 1));
  } catch (error) {
    throw new AppError('云端模型返回的 JSON 无法解析', 502, 'UPSTREAM_ERROR', { cause: error });
  }

  const result = cloudLyricsSchema.safeParse(parsed);
  if (!result.success) {
    throw new AppError('云端模型返回的字段不符合预期', 502, 'UPSTREAM_ERROR', {
      details: result.error.issues.slice(0, 3).map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return result.data;
}
