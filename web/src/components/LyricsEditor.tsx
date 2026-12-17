import { useState } from 'react';
import { Loader2, Sparkles, Wand2, X } from 'lucide-react';
import { Button, TextArea, TextInput } from './ui/controls';

export interface GenerateLyricsInput {
  /** 想写什么 */
  content: string;
  /** 风格、情绪、曲式方向 */
  direction: string;
  /** 人声语言 */
  language: string;
  /** 目标时长（秒） */
  duration: number | null;
  /** 期望段落数 */
  sections: number | null;
}

interface LyricsEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** 润色当前歌词 */
  onPolish: () => void;
  /** 生成歌词：返回生成的文本 */
  onGenerate: (input: GenerateLyricsInput) => Promise<string>;
  isPolishing: boolean;
  isGenerating: boolean;
  /** 对话框里的默认值 */
  defaultLanguage: string;
  defaultDuration: number | null;
  /** 是否配置了云端模型（只有云端模型能真正写词） */
  cloudConfigured: boolean;
  cloudModel: string;
  /** 打开设置页 */
  onOpenSettings: () => void;
  /** 提交中（禁止编辑） */
  disabled?: boolean;
}

type LyricsTab = 'write' | 'generate';

const LANGUAGE_OPTIONS = [
  { value: '', label: '自动判断' },
  { value: 'zh', label: '中文（zh）' },
  { value: 'en', label: 'English（en）' },
  { value: 'ja', label: '日本語（ja）' },
  { value: 'ko', label: '한국어（ko）' },
  { value: 'es', label: 'Español（es）' },
  { value: 'fr', label: 'Français（fr）' },
];

/**
 * 歌词编辑区：两个页签
 * - 填写后润色：自己写歌词，右侧点「润色」交给模型优化
 * - 生成歌词：填内容和方向，由模型写出整段歌词并回填到歌词框
 */
export function LyricsEditor({
  value,
  onChange,
  onPolish,
  onGenerate,
  isPolishing,
  isGenerating,
  defaultLanguage,
  defaultDuration,
  cloudConfigured,
  cloudModel,
  onOpenSettings,
  disabled = false,
}: LyricsEditorProps) {
  const [tab, setTab] = useState<LyricsTab>('write');
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [content, setContent] = useState('');
  const [direction, setDirection] = useState('');
  const [language, setLanguage] = useState(defaultLanguage);
  const [duration, setDuration] = useState(defaultDuration === null ? '' : String(defaultDuration));
  const [sections, setSections] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);

  const lineCount = value.length === 0 ? 0 : value.split('\n').length;
  const charCount = value.length;

  const handleGenerate = async (): Promise<void> => {
    setDialogError(null);
    if (content.trim().length === 0 && direction.trim().length === 0) {
      setDialogError('请先填写想写什么，或者写下风格方向');
      return;
    }
    try {
      await onGenerate({
        content,
        direction,
        language,
        duration: duration.trim().length === 0 ? null : Number(duration),
        sections: sections.trim().length === 0 ? null : Number(sections),
      });
      setIsDialogOpen(false);
      setContent('');
      setDirection('');
      setTab('write');
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : '生成歌词失败');
    }
  };

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-dim">歌词</span>
        <div role="tablist" aria-label="歌词编辑方式" className="inline-flex rounded-sm border border-line bg-ink p-0.5">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'write'}
            onClick={() => setTab('write')}
            className={`rounded-sm px-3 py-1 text-xs transition-colors ${
              tab === 'write' ? 'bg-amber font-medium text-ink' : 'text-dim hover:text-silk'
            }`}
          >
            填写后润色
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'generate'}
            onClick={() => setTab('generate')}
            className={`inline-flex items-center gap-1 rounded-sm px-3 py-1 text-xs transition-colors ${
              tab === 'generate' ? 'bg-amber font-medium text-ink' : 'text-dim hover:text-silk'
            }`}
          >
            <Wand2 aria-hidden="true" className="size-3" />
            生成歌词
          </button>
        </div>
      </div>

      {tab === 'write' && (
        <div className="grid gap-1.5">
          <TextArea
            label=""
            rows={8}
            placeholder={'[Verse 1]\n在这里填写歌词\n\n[Chorus]\n副歌'}
            hint="用 [Verse]、[Chorus]、[Bridge] 等标签标记结构；留空则为纯音乐。"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            disabled={disabled}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-dim/80">
              {lineCount} 行 · {charCount} 字
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {value.length > 0 && (
                <Button
                  variant="ghost"
                  className="px-2 py-1 text-xs"
                  disabled={disabled || isPolishing}
                  onClick={() => onChange('')}
                  title="清空歌词"
                >
                  <X aria-hidden="true" className="size-3" />
                  清空
                </Button>
              )}
              <Button
                variant="secondary"
                className="px-3 py-1.5 text-xs"
                onClick={onPolish}
                loading={isPolishing}
                disabled={disabled || isGenerating || (value.trim().length === 0 && content.trim().length === 0)}
              >
                {!isPolishing && <Wand2 aria-hidden="true" className="size-3.5" />}
                {isPolishing ? '润色中…' : '润色'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {tab === 'generate' && (
        <div className="grid gap-3 rounded-sm border border-line bg-ink px-3.5 py-3">
          {cloudConfigured ? (
            <div className="flex items-start gap-2 text-xs leading-5 text-dim">
              <span className="mt-1 text-signal">●</span>
              <p>
                将由云端模型 <span className="font-mono text-silk">{cloudModel}</span> 写词。说清楚想写什么、
                以及风格方向，模型会写出一版完整歌词并填回歌词框，之后还可以切回「填写后润色」继续调整。
              </p>
            </div>
          ) : (
            <div className="flex items-start justify-between gap-3 rounded-sm border border-amber/30 bg-amber/5 px-3 py-2">
              <p className="text-xs leading-5 text-amber">
                还没有配置云端模型：本地语言模型只能给出编曲大纲，写不出真正的歌词句。
              </p>
              <Button
                variant="secondary"
                className="shrink-0 px-2.5 py-1 text-xs"
                onClick={onOpenSettings}
              >
                去设置
              </Button>
            </div>
          )}
          <div className="flex justify-end">
            <Button
              variant="primary"
              className="px-3.5 py-1.5 text-xs"
              onClick={() => setIsDialogOpen(true)}
              disabled={isGenerating || disabled}
            >
              {isGenerating ? (
                <>
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  生成中…
                </>
              ) : (
                <>
                  <Wand2 aria-hidden="true" className="size-3.5" />
                  填写要求并生成歌词
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      {isDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/80 p-4 backdrop-blur-sm"
          onClick={() => !isGenerating && setIsDialogOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="generate-lyrics-title"
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-lg animate-fade-in border border-line bg-panel p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-3">
              <h3 id="generate-lyrics-title" className="flex items-center gap-2 text-base font-semibold">
                <Sparkles aria-hidden="true" className="size-4 text-amber" />
                生成歌词
              </h3>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => setIsDialogOpen(false)}
                aria-label="关闭生成歌词对话框"
                className="rounded-sm p-1.5 text-dim transition-colors hover:bg-panel-2 hover:text-silk disabled:opacity-50"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>

            <div className="mt-4 grid gap-3">
              <TextArea
                label="想写什么"
                rows={3}
                placeholder="例如：深夜便利店里两个刚下班的陌生人"
                value={content}
                onChange={(event) => setContent(event.target.value)}
                autoFocus
              />
              <TextArea
                label="方向"
                rows={3}
                placeholder="例如：温暖独立民谣，副歌开阔一点，中文演唱"
                value={direction}
                onChange={(event) => setDirection(event.target.value)}
              />
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="gen-lyrics-lang" className="text-xs font-medium text-dim">
                    人声语言
                  </label>
                  <select
                    id="gen-lyrics-lang"
                    value={language}
                    onChange={(event) => setLanguage(event.target.value)}
                    className="w-full rounded-sm border border-line bg-ink px-2.5 py-2 pr-8 text-sm text-silk transition-colors focus:border-amber focus:outline-none focus:ring-2 focus:ring-amber/20"
                  >
                    {LANGUAGE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label === '自动判断' ? '自动判断' : option.label}
                      </option>
                    ))}
                    {language.length > 0 && !LANGUAGE_OPTIONS.some((option) => option.value === language) && (
                      <option value={language}>{language}</option>
                    )}
                  </select>
                </div>
                <TextInput
                  label="时长（秒）"
                  type="number"
                  min={10}
                  max={600}
                  value={duration}
                  placeholder="120"
                  onChange={(event) => setDuration(event.target.value)}
                />
              </div>
              <TextInput
                label="段落数（可选）"
                type="number"
                min={1}
                max={12}
                value={sections}
                placeholder="4"
                onChange={(event) => setSections(event.target.value)}
              />
            </div>

            {dialogError !== null && (
              <p role="alert" className="mt-3 rounded-sm border border-rec/40 bg-rec/10 px-3 py-2 text-xs text-rec">
                {dialogError}
              </p>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setIsDialogOpen(false)} disabled={isGenerating}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={() => void handleGenerate()}
                loading={isGenerating}
              >
                {isGenerating ? '生成中…' : '生成并填入'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
