import { useState } from 'react';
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
}

type LyricsTab = 'write' | 'generate';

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
}: LyricsEditorProps) {
  const [tab, setTab] = useState<LyricsTab>('write');
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [content, setContent] = useState('');
  const [direction, setDirection] = useState('');
  const [language, setLanguage] = useState(defaultLanguage);
  const [duration, setDuration] = useState(defaultDuration === null ? '' : String(defaultDuration));
  const [sections, setSections] = useState('');
  const [dialogError, setDialogError] = useState<string | null>(null);

  const handleGenerate = async (): Promise<void> => {
    setDialogError(null);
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
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-dim">歌词</span>
        <div role="tablist" aria-label="歌词编辑方式" className="inline-flex rounded-sm border border-line bg-ink p-0.5">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'write'}
            onClick={() => setTab('write')}
            className={
              tab === 'write'
                ? 'rounded-sm bg-amber px-3 py-1 text-xs font-medium text-ink'
                : 'rounded-sm px-3 py-1 text-xs text-dim hover:text-silk'
            }
          >
            填写后润色
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'generate'}
            onClick={() => setTab('generate')}
            className={
              tab === 'generate'
                ? 'rounded-sm bg-amber px-3 py-1 text-xs font-medium text-ink'
                : 'rounded-sm px-3 py-1 text-xs text-dim hover:text-silk'
          }
          >
            生成歌词
          </button>
        </div>
      </div>

      {tab === 'write' && (
        <div className="grid gap-2">
          <TextArea
            label=""
            rows={8}
            placeholder={'[Verse 1]\n在这里填写歌词\n\n[Chorus]\n副歌'}
            hint="用 [Verse]、[Chorus]、[Bridge] 等标签标记结构；留空则为纯音乐。"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          <div className="flex justify-end">
            <Button onClick={onPolish} disabled={isPolishing || isGenerating}>
              {isPolishing ? '润色中…' : '润色'}
            </Button>
          </div>
        </div>
      )}

      {tab === 'generate' && (
        <div className="grid gap-3 border border-line bg-ink px-3 py-3">
          <p className="text-xs leading-5 text-dim">
            说清楚想写什么、以及风格方向，模型会写出一版完整歌词并填回上面的歌词框，
            之后还可以切回「填写后润色」继续调整。
          </p>
          {cloudConfigured ? (
            <p className="text-xs leading-5 text-dim">
              将由云端模型 <span className="font-mono text-silk">{cloudModel}</span> 写词。
            </p>
          ) : (
            <div className="grid gap-2">
              <p className="text-xs leading-5 text-amber">
                还没有配置云端模型：本地语言模型只能给出编曲大纲，写不出真正的歌词句。
              </p>
              <div>
                <Button variant="secondary" className="px-3 py-1.5 text-xs" onClick={onOpenSettings}>
                  去设置里填 API Key
                </Button>
              </div>
            </div>
          )}
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => setIsDialogOpen(true)} disabled={isGenerating}>
              {isGenerating ? '生成中…' : '生成歌词'}
            </Button>
          </div>
        </div>
      )}

      {isDialogOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/80 p-4" onClick={() => setIsDialogOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="generate-lyrics-title"
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-lg border border-line bg-panel p-5 shadow-xl"
          >
            <h3 id="generate-lyrics-title" className="text-base font-semibold">
              生成歌词
            </h3>

            <div className="mt-4 grid gap-3">
              <TextArea
                label="想写什么"
                rows={3}
                placeholder="例如：深夜便利店里两个刚下班的陌生人"
                value={content}
                onChange={(event) => setContent(event.target.value)}
              />
              <TextArea
                label="方向"
                rows={3}
                placeholder="例如：温暖独立民谣，副歌开阔一点，中文演唱"
                value={direction}
                onChange={(event) => setDirection(event.target.value)}
              />
              <div className="grid grid-cols-2 gap-3">
                <TextInput
                  label="人声语言"
                  value={language}
                  placeholder="zh"
                  onChange={(event) => setLanguage(event.target.value)}
                />
                <TextInput
                  label="时长（秒）"
                  value={duration}
                  placeholder="120"
                  onChange={(event) => setDuration(event.target.value)}
                />
              </div>
              <TextInput
                label="段落数（可选）"
                value={sections}
                placeholder="4"
                onChange={(event) => setSections(event.target.value)}
              />
            </div>

            {dialogError !== null && (
              <p role="alert" className="mt-3 text-sm text-rec">
                {dialogError}
              </p>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setIsDialogOpen(false)} disabled={isGenerating}>
                取消
              </Button>
              <Button variant="primary" onClick={() => void handleGenerate()} disabled={isGenerating}>
                {isGenerating ? '生成中…' : '生成并填入'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
