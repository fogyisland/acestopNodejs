import { useState } from 'react';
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

  if (!supported) {
    return (
      <p className="text-xs leading-5 text-dim">
        音频分析需要 Python 后端（acestep-api）：C++ 推理后端没有分析接口。
      </p>
    );
  }

  const handleAnalyze = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.analyzeAudio({ mode, audio: file, vocalLanguage: 'zh' }));
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="grid gap-2 border border-line bg-ink px-3 py-2">
      <SelectInput label="分析方式" value={mode} options={MODE_OPTIONS} onChange={(event) => setMode(event.target.value as 'full' | 'codes')} />
      <div className="flex items-center gap-2">
        <Button variant="secondary" className="px-3 py-1.5 text-xs" disabled={isBusy || file === null} onClick={() => void handleAnalyze()}>
          {isBusy ? '分析中…' : '分析音频'}
        </Button>
        {file === null && <span className="text-[11px] text-dim">先选择源音频</span>}
      </div>

      {error !== null && (
        <p role="alert" className="text-xs text-rec">
          {error}
        </p>
      )}

      {result !== null && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
          <div>
            <dt className="text-[11px] text-dim">BPM</dt>
            <dd className="font-mono text-silk">{result.bpm ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-dim">调性</dt>
            <dd className="font-mono text-silk">{result.keyScale.length > 0 ? result.keyScale : '—'}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-dim">拍号</dt>
            <dd className="font-mono text-silk">{result.timeSignature.length > 0 ? result.timeSignature : '—'}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-dim">时长</dt>
            <dd className="font-mono text-silk">{result.duration === null ? '—' : `${result.duration} 秒`}</dd>
          </div>
          {result.genre.length > 0 && (
            <div className="col-span-2">
              <dt className="text-[11px] text-dim">风格</dt>
              <dd className="text-silk">{result.genre}</dd>
            </div>
          )}
          {result.caption.length > 0 && (
            <div className="col-span-2">
              <dt className="text-[11px] text-dim">描述</dt>
              <dd className="text-silk">{result.caption}</dd>
            </div>
          )}
          {result.lyrics.length > 0 && (
            <div className="col-span-2">
              <dt className="text-[11px] text-dim">歌词</dt>
              <dd className="whitespace-pre-wrap text-silk">{result.lyrics}</dd>
            </div>
          )}
          {result.audioCodes !== null && (
            <div className="col-span-2">
              <dt className="text-[11px] text-dim">LM Codes</dt>
              <dd className="max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-dim">
                {result.audioCodes}
              </dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}
