import { useState } from 'react';
import { AudioLines, Loader2, Sparkles, Wand2 } from 'lucide-react';
import { api, toErrorMessage } from '../api/client';
import type { AudioAnalysisResponse, InferenceBackendKind } from '../api/types';
import { Button, SelectInput } from './ui/controls';

interface AnalysisBoxProps {
  file: File | null;
  backendKind: InferenceBackendKind;
}

const MODE_OPTIONS = [
  { value: 'full', label: '音乐理解（BPM / 调性 / 拍号 / 歌词）' },
  { value: 'codes', label: '只提取 LM Codes' },
];

/** 音频分析：LM Codes 与音乐理解（结果回填 BPM、调性、拍号等） */
export function AnalysisBox({ file, backendKind }: AnalysisBoxProps) {
  const supported = backendKind === 'python';
  const [mode, setMode] = useState<'full' | 'codes'>('full');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AudioAnalysisResponse | null>(null);
  const [expanded, setExpanded] = useState(true);

  if (!supported) {
    return (
      <p className="rounded-sm border border-line bg-ink px-3 py-2 text-xs leading-5 text-dim">
        音频分析需要 Python 后端（acestep-api）：C++ 推理后端没有分析接口。
      </p>
    );
  }

  const handleAnalyze = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setResult(null);
    setExpanded(true);
    try {
      setResult(await api.analyzeAudio({ mode, audio: file, vocalLanguage: 'zh' }));
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="grid gap-2.5 rounded-sm border border-line bg-ink px-3 py-3">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-xs font-medium text-silk">
          <AudioLines aria-hidden="true" className="size-3.5 text-amber" />
          音频分析
        </p>
        {result !== null && (
          <button
            type="button"
            onClick={() => setExpanded((previous) => !previous)}
            className="text-[11px] text-dim hover:text-silk"
          >
            {expanded ? '收起结果' : '展开结果'}
          </button>
        )}
      </div>

      <SelectInput
        label="分析方式"
        value={mode}
        options={MODE_OPTIONS}
        onChange={(event) => setMode(event.target.value as 'full' | 'codes')}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          className="px-3 py-1.5 text-xs"
          loading={isBusy}
          disabled={isBusy || file === null}
          onClick={() => void handleAnalyze()}
        >
          {!isBusy && <Sparkles aria-hidden="true" className="size-3.5" />}
          {isBusy ? '分析中…' : '分析音频'}
        </Button>
        {file === null && <span className="text-[11px] text-dim">先在上面选择源音频</span>}
        {isBusy && (
          <span className="flex items-center gap-1.5 text-[11px] text-amber">
            <Loader2 aria-hidden="true" className="size-3 animate-spin" />
            正在理解音乐内容…
          </span>
        )}
        {file !== null && !isBusy && result === null && (
          <span className="flex items-center gap-1 text-[11px] text-dim/80">
            <Wand2 aria-hidden="true" className="size-3" />
            识别结果可辅助填写参数
          </span>
        )}
      </div>

      {error !== null && (
        <p role="alert" className="rounded-sm border border-rec/40 bg-rec/10 px-2.5 py-2 text-xs text-rec">
          {error}
        </p>
      )}

      {result !== null && expanded && (
        <div className="grid gap-2 border-t border-line pt-2.5 animate-fade-in">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-[11px] text-dim">BPM</dt>
              <dd className="font-mono text-silk">{result.bpm ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-dim">调性</dt>
              <dd className="truncate font-mono text-silk">{result.keyScale.length > 0 ? result.keyScale : '—'}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-dim">拍号</dt>
              <dd className="font-mono text-silk">{result.timeSignature.length > 0 ? result.timeSignature : '—'}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-dim">时长</dt>
              <dd className="font-mono text-silk">{result.duration === null ? '—' : `${result.duration} 秒`}</dd>
            </div>
          </dl>
          {result.genre.length > 0 && (
            <div>
              <p className="text-[11px] text-dim">风格</p>
              <p className="text-xs text-silk">{result.genre}</p>
            </div>
          )}
          {result.caption.length > 0 && (
            <div>
              <p className="text-[11px] text-dim">描述</p>
              <p className="text-xs leading-5 text-silk">{result.caption}</p>
            </div>
          )}
          {result.lyrics.length > 0 && (
            <div>
              <p className="text-[11px] text-dim">歌词</p>
              <pre className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap font-sans text-xs leading-5 text-silk">
                {result.lyrics}
              </pre>
            </div>
          )}
          {result.audioCodes !== null && (
            <details className="text-[11px] text-dim">
              <summary className="cursor-pointer hover:text-silk">LM Codes</summary>
              <pre className="mt-1 max-h-24 overflow-auto break-all whitespace-pre-wrap rounded-sm bg-panel px-2 py-1.5 font-mono text-[11px] text-dim">
                {result.audioCodes}
              </pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
