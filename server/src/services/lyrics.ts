/**
 * 歌词的规则化整理与扩写。
 *
 * 目的有两个：
 * 1. 语言模型不一定可用（显存有限时可以不加载），此时仍能给出可用的歌词结构；
 * 2. 即使语言模型可用，也要统一段落标签、段落顺序与空行，避免模型输出格式参差。
 *
 * 规则模式只整理和复用已有句子，不会凭空写出新词，这一点会写进返回的 note 里。
 */

export type LyricsStyle = 'expand' | 'polish' | 'both';

export interface LyricsRuleInput {
  prompt: string;
  lyrics: string;
  language: string;
  duration: number | null;
  sections: number | null;
  style: LyricsStyle;
}

export interface LyricsSection {
  /** 规范化后的段落名，例如 Verse / Chorus */
  title: string;
  /** 规范化前的原始标题 */
  rawTitle: string;
  lines: string[];
}

export interface LyricsRuleResult {
  lyrics: string;
  note: string;
  sections: string[];
}

const SECTION_ALIASES: Record<string, string> = {
  intro: 'Intro',
  前奏: 'Intro',
  instrumental: 'Instrumental',
  间奏: 'Instrumental',
  interlude: 'Instrumental',
  verse: 'Verse',
  主歌: 'Verse',
  'pre-chorus': 'Pre-Chorus',
  prechorus: 'Pre-Chorus',
  预副歌: 'Pre-Chorus',
  chorus: 'Chorus',
  副歌: 'Chorus',
  hook: 'Chorus',
  refrain: 'Chorus',
  bridge: 'Bridge',
  桥段: 'Bridge',
  breakdown: 'Breakdown',
  drop: 'Drop',
  rap: 'Rap',
  outro: 'Outro',
  尾奏: 'Outro',
  ending: 'Outro',
};

const SECTION_HEADER_PATTERN = /^\s*(?:\[|\(|\(|（|【)\s*([^)\]）】]+?)\s*(?:\]|\)|）|】)\s*$/;

/** 结构模板：按目标段落数给出常见歌曲结构 */
const STRUCTURE_TEMPLATES: string[][] = [
  ['Verse', 'Chorus'],
  ['Verse', 'Chorus', 'Verse'],
  ['Verse', 'Chorus', 'Verse', 'Chorus'],
  ['Verse', 'Chorus', 'Verse', 'Chorus', 'Bridge'],
  ['Verse', 'Chorus', 'Verse', 'Bridge', 'Chorus', 'Outro'],
  ['Verse', 'Chorus', 'Verse', 'Chorus', 'Bridge', 'Chorus', 'Outro'],
];

function normalizeSectionTitle(rawTitle: string): string {
  // 去掉编号后再查别名，"Verse 1"、"主歌2" 都能归一到 Verse
  const key = rawTitle.replace(/[\s_-]/g, '').replace(/\d+$/, '').toLowerCase();
  return SECTION_ALIASES[key] ?? rawTitle.trim();
}

function sectionKind(title: string): 'verse' | 'chorus' | 'bridge' | 'other' {
  const key = title.replace(/[\s_-]/g, '').toLowerCase();
  if (key.startsWith('chorus') || key === '副歌' || key.startsWith('hook')) return 'chorus';
  if (key.startsWith('verse') || key === '主歌') return 'verse';
  if (key.startsWith('bridge') || key === '桥段') return 'bridge';
  return 'other';
}

/** 把歌词解析成段落；没有段落标签时整体视为一节主歌 */
export function parseLyricSections(lyrics: string): LyricsSection[] {
  const sections: LyricsSection[] = [];
  let current: LyricsSection | null = null;

  for (const rawLine of lyrics.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;

    const headerMatch = SECTION_HEADER_PATTERN.exec(line);
    if (headerMatch !== null && headerMatch[1] !== undefined) {
      const rawTitle = headerMatch[1].trim();
      current = { title: normalizeSectionTitle(rawTitle), rawTitle, lines: [] };
      sections.push(current);
      continue;
    }

    if (current === null) {
      current = { title: 'Verse', rawTitle: 'Verse', lines: [] };
      sections.push(current);
    }
    current.lines.push(line);
  }

  return sections;
}

/** 按类型收集已有段落：同一类型可以有多段（比如用户写了 Verse 1 和 Verse 2） */
function collectPools(sections: LyricsSection[]): Map<string, LyricsSection[]> {
  const pools = new Map<string, LyricsSection[]>();
  for (const section of sections) {
    const kind = sectionKind(section.title);
    if (kind === 'other' || section.lines.length === 0) continue;
    const pool = pools.get(kind) ?? [];
    pool.push(section);
    pools.set(kind, pool);
  }
  return pools;
}

function targetSectionCount(duration: number | null, sections: number | null): number {
  if (sections !== null) return Math.min(Math.max(sections, 2), STRUCTURE_TEMPLATES.length);
  if (duration === null) return 4;
  if (duration <= 45) return 3;
  if (duration <= 90) return 4;
  if (duration <= 180) return 5;
  return 6;
}

function buildTemplate(count: number): string[] {
  const template = STRUCTURE_TEMPLATES[count - 1] ?? STRUCTURE_TEMPLATES[3] ?? ['Verse', 'Chorus'];
  return [...template];
}

function renderSections(sections: LyricsSection[]): string {
  const counters = new Map<string, number>();

  return sections
    .filter((section) => section.lines.length > 0)
    .map((section) => {
      const kind = sectionKind(section.title);
      let header: string;

      if (kind === 'verse' || kind === 'chorus' || kind === 'bridge') {
        const count = (counters.get(section.title) ?? 0) + 1;
        counters.set(section.title, count);
        // 主歌按顺序编号，副歌与桥段保持原名，符合常见写法
        header = kind === 'verse' ? `${section.title} ${count}` : section.title;
      } else {
        header = section.rawTitle.length > 0 ? section.rawTitle : section.title;
      }

      return `[${header}]\n${section.lines.join('\n')}`;
    })
    .join('\n\n');
}

/**
 * 规则模式下的歌词处理：
 * - polish：保留用户原有段落顺序，只规范标题与空行；
 * - expand：按结构模板重排段落，内容复用用户已有的句子。
 */
export function expandLyricsWithRules(input: LyricsRuleInput): LyricsRuleResult {
  const parsed = parseLyricSections(input.lyrics);
  const hasContent = parsed.some((section) => section.lines.length > 0);

  if (!hasContent) {
    const trimmed = input.lyrics.trim();
    if (trimmed.length > 0) {
      // 原歌词里没有句子，但有标记（例如语言模型写的 [Instrumental]），原样保留
      return {
        lyrics: trimmed,
        note: '原歌词没有可展开的句子，已原样保留。',
        sections: parsed.map((section) => section.title),
      };
    }

    const count = targetSectionCount(input.duration, input.sections);
    const skeleton = buildTemplate(count)
      .map((title) => `[${title}]`)
      .join('\n\n');
    return {
      lyrics: skeleton,
      note: '没有可用的原歌词：已给出建议的段落结构，请补充歌词内容或启用语言模型自动写词。',
      sections: buildTemplate(count),
    };
  }

  if (input.style === 'polish') {
    const sections = parsed.filter((section) => section.lines.length > 0);
    return {
      lyrics: renderSections(sections),
      note: `已整理为 ${sections.length} 个段落（沿用你的原句）。`,
      sections: sections.map((section) => section.title),
    };
  }

  const pools = collectPools(parsed);
  const template = buildTemplate(targetSectionCount(input.duration, input.sections));

  const expanded: LyricsSection[] = [];
  for (const title of template) {
    const kind = sectionKind(title);
    const source = pools.get(kind)?.shift();
    if (source === undefined) continue;
    expanded.push({ title: source.title, rawTitle: source.rawTitle, lines: [...source.lines] });
  }

  const usedTemplate = expanded.length > 0 ? expanded : parsed.filter((section) => section.lines.length > 0);
  const missingCount = template.length - expanded.length;

  const notes: string[] = [];
  notes.push(
    usedTemplate === expanded
      ? `已按结构规则整理为 ${usedTemplate.length} 个段落。`
      : '你的段落标签不足以套用结构模板，已保留原有段落。',
  );
  if (missingCount > 0) {
    notes.push(`结构模板里还有 ${missingCount} 个段落没有内容，需要你补充或启用语言模型。`);
  }
  notes.push('规则模式只整理你已有的句子，不会新写歌词。');

  return {
    lyrics: renderSections(usedTemplate),
    note: notes.join(''),
    sections: usedTemplate.map((section) => section.title),
  };
}
