import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Dices, Play, Sparkles } from 'lucide-react';
import { api, toErrorMessage, type TaskFiles } from '../api/client';
import { LYRICS_ENGINE_LABELS, type InferenceBackendKind, type ModelInfo } from '../api/types';
import {
  applyFormatResult,
  applyRandomSample,
  buildTaskRequest,
  parseOptionalNumber,
  updateField,
  type CreateMode,
  type TaskFormState,
} from '../lib/taskForm';
import { AdvancedFields } from './AdvancedFields';
import { AudioFileField } from './AudioFileField';
import { EditFields } from './EditFields';
import { LyricsEditor, type GenerateLyricsInput } from './LyricsEditor';
import { Button, SectionLabel, Segmented, SelectInput, TextArea, TextInput, Toggle } from './ui/controls';

const MODE_OPTIONS: Array<{ value: CreateMode; label: string }> = [
  { value: 'simple', label: '一句话' },
  { value: 'custom', label: '自定义' },
  { value: 'edit', label: '音频编辑' },
];

const MESSAGE_TIMEOUT_MS = 6_000;

const VOCAL_LANGUAGE_OPTIONS = [
  { value: '', label: '自动判断' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' },
  { value: 'ja', label: '日本語' },
  { value: 'ko', label: '한국어' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
  { value: 'pt', label: 'Português' },
  { value: 'ru', label: 'Русский' },
];

const AUDIO_FORMAT_OPTIONS = [
  { value: 'mp3', label: 'MP3' },
  { value: 'flac', label: 'FLAC' },
  { value: 'wav', label: 'WAV' },
  { value: 'wav32', label: 'WAV 32-bit' },
  { value: 'opus', label: 'Opus' },
  { value: 'aac', label: 'AAC' },
];

const TIME_SIGNATURE_OPTIONS = [
  { value: '', label: '自动' },
  { value: '2', label: '2/4' },
  { value: '3', label: '3/4' },
  { value: '4', label: '4/4' },
  { value: '6', label: '6/8' },
];

const KEY_SCALE_OPTIONS = [
  'C Major', 'C minor', 'C# Major', 'C# minor', 'D Major', 'D minor', 'D# Major', 'D# minor',
  'E Major', 'E minor', 'F Major', 'F minor', 'F# Major', 'F# minor', 'G Major', 'G minor',
  'G# Major', 'G# minor', 'A Major', 'A minor', 'A# Major', 'A# minor', 'B Major', 'B minor',
];

const INLINE_ERROR_TIMEOUT_MS = 8_000;

type SetField = <K extends keyof TaskFormState>(key: K, value: TaskFormState[K]) => void;

interface CustomFieldsProps {
  form: TaskFormState;
  setField: SetField;
  files: TaskFiles;
  onFilesChange: (files: TaskFiles) => void;
  models: ModelInfo[];
  onPolish: () => void;
  onGenerateLyrics: (input: GenerateLyricsInput) => Promise<string>;
  isPolishing: boolean;
  isGeneratingLyrics: boolean;
  /** 是否配置了云端模型 */
  cloudAvailable: boolean;
  cloudModel: string;
  onOpenSettings: () => void;
  disabled: boolean;
}

/** 自定义模式：描述、歌词、音乐属性、参考音频与高级参数；仅 form / files 等真正依赖变化时才重渲染 */
const CustomFields = memo(function CustomFields({
  form,
  setField,
  files,
  onFilesChange,
  models,
  onPolish,
  onGenerateLyrics,
  isPolishing,
  isGeneratingLyrics,
  cloudAvailable,
  cloudModel,
  onOpenSettings,
  disabled,
}: CustomFieldsProps) {
  return (
    <div className="grid gap-4">
      <TextArea
        label="音乐描述"
        rows={4}
        placeholder="例如：轻快的流行摇滚，电吉他、紧凑的鼓点和抓耳的合成器旋律"
        hint="写清风格、乐器、情绪和节奏感。"
        value={form.prompt}
        onChange={(event) => setField('prompt', event.target.value)}
      />
      <LyricsEditor
        value={form.lyrics}
        onChange={(value) => setField('lyrics', value)}
        onPolish={onPolish}
        onGenerate={onGenerateLyrics}
        isPolishing={isPolishing}
        isGenerating={isGeneratingLyrics}
        defaultLanguage={form.vocalLanguage}
        defaultDuration={parseOptionalNumber(form.audioDuration) ?? null}
        cloudConfigured={cloudAvailable}
        cloudModel={cloudModel}
        onOpenSettings={onOpenSettings}
        disabled={disabled}
      />

      <div className="grid gap-3">
        <SectionLabel>音乐属性</SectionLabel>
        <div className="grid gap-3 sm:grid-cols-3">
          <TextInput
            label="速度 BPM"
            type="number"
            min={30}
            max={300}
            step={1}
            placeholder="自动"
            value={form.bpm}
            onChange={(event) => setField('bpm', event.target.value)}
          />
          <TextInput
            label="调性"
            list="key-scale-options"
            placeholder="自动"
            value={form.keyScale}
            onChange={(event) => setField('keyScale', event.target.value)}
          />
          <SelectInput
            label="拍号"
            value={form.timeSignature}
            options={TIME_SIGNATURE_OPTIONS}
            onChange={(event) => setField('timeSignature', event.target.value)}
          />
        </div>
      </div>

      <div className="grid gap-2">
        <Toggle
          label="启用语言模型规划（thinking）"
          description="由 5Hz 语言模型先生成歌曲蓝图，质量和结构更好。"
          checked={form.thinking}
          onChange={(checked) => setField('thinking', checked)}
        />
        <Toggle
          label="提交时让模型润色描述和歌词"
          description="等价于先点“润色”再生成。"
          checked={form.useFormat}
          onChange={(checked) => setField('useFormat', checked)}
        />
      </div>

      <AudioFileField
        label="参考音频"
        file={files.referenceAudio}
        onChange={(file) => onFilesChange({ ...files, referenceAudio: file })}
        hint="可选。用一段音频引导音色和风格。"
      />

      <AdvancedFields form={form} setField={setField} models={models} />
    </div>
  );
});

interface CreatePanelProps {
  form: TaskFormState;
  onFormChange: (updater: (previous: TaskFormState) => TaskFormState) => void;
  onSubmit: (payload: Record<string, unknown>, files: TaskFiles) => Promise<void>;
  models: ModelInfo[];
  backendKind: InferenceBackendKind;
  lmAvailable: boolean;
  /** 是否配置了云端大模型 */
  cloudAvailable: boolean;
  /** 云端模型名，未配置时为空 */
  cloudModel: string;
  /** 打开设置页 */
  onOpenSettings: () => void;
}

/** 内联提示条：错误可关闭，短暂显示后自动消失 */
function FormMessage({ tone, children, onDismiss }: { tone: 'error' | 'ok' | 'info'; children: ReactNode; onDismiss?: () => void }) {
  const styles =
    tone === 'error'
      ? 'border-rec/40 bg-rec/10 text-rec'
      : tone === 'ok'
        ? 'border-signal/30 bg-signal/10 text-signal'
        : 'border-line bg-ink text-dim';
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`mt-3 flex items-start gap-2 rounded-sm border px-3 py-2 text-xs leading-5 animate-fade-in ${styles}`}
    >
      <span className="flex-1">{children}</span>
      {onDismiss !== undefined && (
        <button type="button" onClick={onDismiss} aria-label="关闭提示" className="shrink-0 opacity-70 hover:opacity-100">
          ×
        </button>
      )}
    </div>
  );
}

/** 生成控制台：三种模式共用输出格式、批量数量等通用参数 */
export function CreatePanel({
  form,
  onFormChange,
  onSubmit,
  models,
  backendKind,
  lmAvailable,
  cloudAvailable,
  cloudModel,
  onOpenSettings,
}: CreatePanelProps) {
  const [files, setFiles] = useState<TaskFiles>({ referenceAudio: null, sourceAudio: null });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isFormatting, setIsFormatting] = useState(false);
  const [isExpanding, setIsExpanding] = useState(false);
  const [isSampling, setIsSampling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const setField = useCallback<SetField>(
    (key, value) => {
      onFormChange((previous) => updateField(previous, key, value));
    },
    [onFormChange],
  );

  const dismissMessage = useCallback(() => setMessage(null), []);
  const dismissError = useCallback(() => setError(null), []);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);
    setMessage(null);

    const built = buildTaskRequest(form, files);
    if (built.error !== null) {
      setError(built.error);
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit(built.payload, files);
      setMessage('已提交到推理服务队列，进度会显示在右侧走带列表。');
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFormat = useCallback(async (): Promise<void> => {
    setError(null);
    setMessage(null);
    if (form.prompt.trim().length === 0 && form.lyrics.trim().length === 0) {
      setError('请先填写音乐描述或歌词，再使用润色');
      return;
    }

    setIsFormatting(true);
    try {
      const result = await api.format({
        prompt: form.prompt,
        lyrics: form.lyrics,
        metadata: {
          duration: parseOptionalNumber(form.audioDuration),
          bpm: parseOptionalNumber(form.bpm),
          keyScale: form.keyScale.trim() || undefined,
          timeSignature: form.timeSignature || undefined,
          language: form.vocalLanguage || undefined,
        },
      });
      onFormChange((previous) => applyFormatResult(previous, result));
      const engineLabel = result.engine === undefined ? '' : `${LYRICS_ENGINE_LABELS[result.engine]}：`;
      setMessage(`${engineLabel}${result.note ?? '已润色描述和歌词'}`);
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsFormatting(false);
    }
  }, [form, onFormChange]);

  /** 「生成歌词」页签的对话框提交：按填写的内容与方向写一版歌词，生成完成后回填到歌词框。 */
  const handleGenerateLyrics = useCallback(
    async (input: GenerateLyricsInput): Promise<string> => {
      setError(null);
      setMessage(null);

      const direction = [input.content.trim(), input.direction.trim()].filter((part) => part.length > 0).join('；');
      const prompt = direction.length > 0 ? direction : form.prompt.trim();
      if (prompt.length === 0) {
        throw new Error('请先填写想写什么，或者填写音乐描述');
      }

      setIsExpanding(true);
      try {
        const result = await api.expandLyrics({
          prompt,
          lyrics: '',
          language: input.language.length > 0 ? input.language : form.vocalLanguage,
          duration: input.duration ?? parseOptionalNumber(form.audioDuration),
          sections: input.sections ?? undefined,
          style: 'expand',
        });

        onFormChange((previous) => ({
          ...previous,
          lyrics: result.lyrics,
          bpm: result.bpm === null ? previous.bpm : String(result.bpm),
          keyScale: result.keyScale.length > 0 ? result.keyScale : previous.keyScale,
          timeSignature: result.timeSignature.length > 0 ? result.timeSignature : previous.timeSignature,
          audioDuration: result.duration === null ? previous.audioDuration : String(result.duration),
          vocalLanguage: result.vocalLanguage.length > 0 ? result.vocalLanguage : previous.vocalLanguage,
        }));
        setMessage(`${LYRICS_ENGINE_LABELS[result.engine]}：${result.note}`);
        return result.lyrics;
      } catch (caught) {
        setError(toErrorMessage(caught));
        throw caught;
      } finally {
        setIsExpanding(false);
      }
    },
    [form.prompt, form.vocalLanguage, form.audioDuration, onFormChange],
  );

  const handleRandom = async (): Promise<void> => {
    setError(null);
    setMessage(null);
    setIsSampling(true);
    try {
      const sample = await api.randomSample(form.mode === 'simple' ? 'simple_mode' : 'custom_mode');
      onFormChange((previous) => applyRandomSample(previous, sample));
      setMessage('已载入随机示例，可以直接生成或再改改。');
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsSampling(false);
    }
  };

  const isBusy = isSubmitting || isFormatting || isExpanding || isSampling;
  const showDuration = form.mode !== 'edit';

  // 提示条自动消失（错误保留更久）
  const dismissibleMessage = message;
  useAutoDismiss(dismissibleMessage, dismissMessage, MESSAGE_TIMEOUT_MS);
  useAutoDismiss(error, dismissError, INLINE_ERROR_TIMEOUT_MS);

  const canSubmit = useMemo(() => {
    if (form.mode === 'simple') return form.sampleQuery.trim().length > 0;
    if (form.mode === 'custom') return form.prompt.trim().length > 0 || form.lyrics.trim().length > 0;
    return files.sourceAudio !== null;
  }, [form, files.sourceAudio]);

  const submitLabel = form.mode === 'edit' ? '处理音频' : '生成音乐';
  const handlePolish = useCallback(() => {
    void handleFormat();
  }, [handleFormat]);

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      onKeyDown={(event) => {
        // Ctrl/⌘ + Enter：在多行文本框里也能直接提交
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          if (!isBusy) formRef.current?.requestSubmit();
        }
      }}
      aria-labelledby="console-heading"
      className="border border-line bg-panel shadow-[0_1px_0_rgba(255,255,255,0.02)_inset]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 lg:px-5">
        <h2 id="console-heading" className="flex items-center gap-2 text-base font-semibold">
          <Sparkles aria-hidden="true" className="size-4 text-amber" />
          生成
        </h2>
        <Segmented
          label="生成模式"
          value={form.mode}
          options={MODE_OPTIONS}
          onChange={(mode) => setField('mode', mode)}
        />
      </div>

      <div className="grid gap-4 px-4 py-4 lg:px-5">
        {backendKind === 'cpp' && (
          <div className="grid gap-1 border border-line border-l-2 border-l-amber/60 bg-ink px-3 py-2 text-xs leading-5 text-dim">
            <p>当前为 C++ 推理后端：不支持音轨分离、编曲补全和参考音频，输出仅支持 MP3 和 WAV。</p>
            {!lmAvailable && (
              <p>
                {cloudAvailable
                  ? `本地未加载语言模型，但已配置云端模型（${cloudModel}）：「扩展歌词」会由云端模型写词并返回结构化段落。`
                  : '未加载语言模型：自动写词和润色需要配置云端模型（CLOUD_LLM_API_KEY）或更大的显存；歌词扩展按钮会退化成段落整理。'}
              </p>
            )}
          </div>
        )}

        {form.mode === 'simple' && (
          <div className="grid gap-4">
            <TextArea
              label="用一句话描述你想要的歌"
              rows={4}
              placeholder="例如：安静的夜晚，一首柔和的孟加拉语情歌"
              hint="风格、乐器、情绪、语言都可以写。描述里带“纯音乐”会生成无人声版本。"
              value={form.sampleQuery}
              onChange={(event) => setField('sampleQuery', event.target.value)}
            />
            <Toggle
              label="启用语言模型规划（thinking）"
              description="由 5Hz 语言模型先生成歌曲蓝图，质量和结构更好。"
              checked={form.thinking}
              onChange={(checked) => setField('thinking', checked)}
            />
          </div>
        )}

        {form.mode === 'custom' && (
          <CustomFields
            form={form}
            setField={setField}
            files={files}
            onFilesChange={setFiles}
            models={models}
            onPolish={handlePolish}
            onGenerateLyrics={handleGenerateLyrics}
            isPolishing={isFormatting}
            isGeneratingLyrics={isExpanding}
            cloudAvailable={cloudAvailable}
            cloudModel={cloudModel}
            onOpenSettings={onOpenSettings}
            disabled={isSubmitting}
          />
        )}

        {form.mode === 'edit' && (
          <EditFields
            form={form}
            setField={setField}
            files={files}
            onFilesChange={setFiles}
            models={models}
            backendKind={backendKind}
          />
        )}

        <div className="grid gap-3 border-t border-line pt-4">
          <SectionLabel>输出</SectionLabel>
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectInput
              label="人声语言"
              value={form.vocalLanguage}
              options={VOCAL_LANGUAGE_OPTIONS}
              onChange={(event) => setField('vocalLanguage', event.target.value)}
            />
            <SelectInput
              label="音频格式"
              value={form.audioFormat}
              options={AUDIO_FORMAT_OPTIONS}
              onChange={(event) => setField('audioFormat', event.target.value)}
            />
            <TextInput
              label="生成数量"
              type="number"
              min={1}
              max={8}
              step={1}
              value={form.batchSize}
              onChange={(event) => setField('batchSize', event.target.value)}
              hint="一次生成 1–8 条候选。"
            />
            {showDuration && (
              <TextInput
                label="时长（秒）"
                type="number"
                min={10}
                max={600}
                step={1}
                placeholder="自动"
                value={form.audioDuration}
                onChange={(event) => setField('audioDuration', event.target.value)}
                hint="10–600 秒，留空由模型决定。"
              />
            )}
          </div>
        </div>
      </div>

      {/* 底部操作栏：sticky 贴在视口底部附近，长表单无需滚回顶部就能提交 */}
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-line bg-panel/95 px-4 py-3 backdrop-blur lg:px-5">
        <Button type="submit" variant="primary" disabled={isBusy} loading={isSubmitting} className="min-w-28">
          {isSubmitting ? (
            '正在提交…'
          ) : (
            <>
              <Play aria-hidden="true" className="size-3.5 fill-current" />
              {submitLabel}
            </>
          )}
        </Button>
        {form.mode !== 'edit' && (
          <Button onClick={() => void handleRandom()} disabled={isBusy} loading={isSampling}>
            {!isSampling && <Dices aria-hidden="true" className="size-3.5" />}
            {isSampling ? '加载中…' : '随机示例'}
          </Button>
        )}
        <span className="ml-auto hidden text-[11px] text-dim/80 sm:inline">
          {form.mode === 'custom' && form.useFormat
            ? '提交前会自动润色'
            : canSubmit
              ? 'Ctrl / ⌘ + Enter 提交'
              : '填写必填项后即可提交'}
        </span>
      </div>

      {(error !== null || message !== null) && (
        <div className="px-4 pb-3 lg:px-5">
          {error !== null && <FormMessage tone="error" onDismiss={dismissError}>{error}</FormMessage>}
          {message !== null && <FormMessage tone="ok" onDismiss={dismissMessage}>{message}</FormMessage>}
        </div>
      )}

      <datalist id="key-scale-options">
        {KEY_SCALE_OPTIONS.map((keyScale) => (
          <option key={keyScale} value={keyScale} />
        ))}
      </datalist>
    </form>
  );
}

/** 提示出现后定时自动消失；value 变化时重新计时 */
function useAutoDismiss(value: string | null, dismiss: () => void, delayMs: number): void {
  useEffect(() => {
    if (value === null) return;
    const timer = window.setTimeout(dismiss, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, dismiss, delayMs]);
}
