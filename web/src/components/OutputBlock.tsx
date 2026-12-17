import { memo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { InferenceBackendKind, TaskOutput } from '../api/types';
import { TakeAnalysis } from './TakeAnalysis';
import { TakePlayer } from './TakePlayer';

interface OutputBlockProps {
  taskId: string;
  taskLyrics: string;
  output: TaskOutput;
  audioFormat: string;
  backendKind: InferenceBackendKind;
}

/**
 * 单条输出的播放器 + 评分/LRC。
 * 评分/LRC 默认折叠：列表中有很多任务时不为每条输出渲染额外按钮，展开才挂载；
 * 这样首屏渲染的节点数明显减少，同时保留了完整能力。
 */
function OutputBlockInner({ taskId, taskLyrics, output, audioFormat, backendKind }: OutputBlockProps) {
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const hasLyrics = output.lyrics.length > 0 || taskLyrics.length > 0;
  const canAnalyze = backendKind === 'python';
  const downloadName = `acestep-${taskId.slice(0, 8)}-take${output.index + 1}.${audioFormat}`;

  return (
    <div>
      <TakePlayer playerId={`${taskId}-${output.index}`} output={output} downloadName={downloadName} />
      {canAnalyze && (
        <div className="mt-1.5">
          <button
            type="button"
            aria-expanded={analysisOpen}
            onClick={() => setAnalysisOpen((previous) => !previous)}
            className="inline-flex min-h-8 items-center gap-1 rounded-sm px-1.5 py-1 text-[11px] text-dim transition-colors hover:text-silk"
          >
            <ChevronDown
              aria-hidden="true"
              className={`size-3 transition-transform duration-200 ${analysisOpen ? 'rotate-180' : ''}`}
            />
            {analysisOpen ? '收起评分 / LRC' : '评分 / LRC'}
          </button>
          {analysisOpen && (
            <TakeAnalysis
              taskId={taskId}
              takeIndex={output.index}
              backendKind={backendKind}
              hasLyrics={hasLyrics}
            />
          )}
        </div>
      )}
    </div>
  );
}

export const OutputBlock = memo(OutputBlockInner);
