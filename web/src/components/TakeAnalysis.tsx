import { useState } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { InferenceBackendKind } from '../api/types';
import { Button } from './ui/controls';

interface TakeAnalysisProps {
  taskId: string;
  takeIndex: number;
  backendKind: InferenceBackendKind;
  /** 是否已有歌词（没有歌词时评分与 LRC 没有意义） */
  hasLyrics: boolean;
}

function downloadLrc(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** 单条结果的质量评分与 LRC 时间戳（需要推理服务提供评分接口） */
export function TakeAnalysis({ taskId, takeIndex, backendKind, hasLyrics }: TakeAnalysisProps) {
  const supported = backendKind === 'python';
  const [isBusy, setIsBusy] = useState<'score' | 'lrc' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [score, setScore] = useState<string | null>(null);
  const [lrc, setLrc] = useState<string | null>(null);

  if (!supported) {
    return null;
  }

  const handleScore = async (): Promise<void> => {
    setIsBusy('score');
    setError(null);
    try {
      const result = await api.score(taskId, takeIndex);
      setScore(result.score === null ? result.message : `对齐评分 ${result.score.toFixed(4)}`);
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsBusy(null);
    }
  };

  const handleLrc = async (): Promise<void> => {
    setIsBusy('lrc');
    setError(null);
    try {
      const result = await api.lrc(taskId, takeIndex);
      setLrc(result.lrc.length > 0 ? result.lrc : result.message);
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsBusy(null);
    }
  };

  return (
    <div className="mt-1.5 grid gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          className="px-2 py-1 text-xs"
          disabled={isBusy !== null || !hasLyrics}
          onClick={() => void handleScore()}
          title={hasLyrics ? '计算歌词与音频的对齐评分' : '没有歌词，无法评分'}
        >
          {isBusy === 'score' ? '评分中…' : '评分'}
        </Button>
        <Button
          variant="ghost"
          className="px-2 py-1 text-xs"
          disabled={isBusy !== null || !hasLyrics}
          onClick={() => void handleLrc()}
          title={hasLyrics ? '生成带时间轴的 LRC 歌词' : '没有歌词，无法生成 LRC'}
        >
          {isBusy === 'lrc' ? '生成中…' : 'LRC'}
        </Button>
        {lrc !== null && lrc.includes('[') && (
          <Button
            variant="ghost"
            className="px-2 py-1 text-xs"
            onClick={() => downloadLrc(`acestep-${taskId.slice(0, 8)}-take${takeIndex + 1}.lrc`, lrc)}
          >
            下载 .lrc
          </Button>
        )}
        {score !== null && <span className="text-[11px] text-signal">{score}</span>}
      </div>

      {lrc !== null && (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap border border-line bg-ink px-2 py-1.5 font-mono text-[11px] leading-4 text-dim">
          {lrc}
        </pre>
      )}
      {error !== null && (
        <p role="alert" className="text-[11px] text-rec">
          {error}
        </p>
      )}
    </div>
  );
}
