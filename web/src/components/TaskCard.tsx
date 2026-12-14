import type { InferenceBackendKind, TaskStatus, TaskView } from '../api/types';
import { formatClock, formatPercent } from '../lib/format';
import { TakeAnalysis } from './TakeAnalysis';
import { TakePlayer } from './TakePlayer';
import { Button, StatusDot, type StatusTone } from './ui/controls';

const STATUS_META: Record<TaskStatus, { label: string; tone: StatusTone }> = {
  queued: { label: '排队中', tone: 'idle' },
  running: { label: '生成中', tone: 'busy' },
  succeeded: { label: '完成', tone: 'ok' },
  failed: { label: '失败', tone: 'error' },
};

const STAGE_LABELS: Record<string, string> = {
  queued: '等待队列',
  running: '正在生成',
  succeeded: '已完成',
  failed: '已失败',
};

const TASK_TYPE_LABELS: Record<string, string> = {
  text2music: '文生音乐',
  cover: '翻唱',
  repaint: '局部重绘',
  extract: '音轨分离',
  lego: '叠加音轨',
  complete: '编曲补全',
};

function getTitle(task: TaskView): string {
  const { request } = task;
  if (request.sampleQuery.length > 0) return request.sampleQuery;
  if (request.prompt.length > 0) return request.prompt;
  if (request.lyrics.length > 0) return request.lyrics.split('\n')[0] ?? '未命名';
  return TASK_TYPE_LABELS[request.taskType] ?? '未命名任务';
}

function formatStage(task: TaskView): string {
  const stage = task.stage === null ? '' : (STAGE_LABELS[task.stage] ?? task.stage);
  if (task.status === 'queued' && task.queuePosition !== null) {
    return `${stage || '等待队列'}，队列第 ${task.queuePosition} 位`;
  }
  return stage || '处理中';
}

interface SummaryItemProps {
  label: string;
  value: string;
  mono?: boolean;
}

function SummaryItem({ label, value, mono = false }: SummaryItemProps) {
  return (
    <div>
      <dt className="text-[11px] text-dim">{label}</dt>
      <dd className={mono ? 'font-mono text-xs text-silk' : 'text-xs text-silk'}>{value}</dd>
    </div>
  );
}

interface TaskCardProps {
  task: TaskView;
  onRemove: () => void;
  onReuse: () => void;
  backendKind: InferenceBackendKind;
}

/** 一条任务：状态、进度、生成结果与请求详情 */
export function TaskCard({ task, onRemove, onReuse, backendKind }: TaskCardProps) {
  const meta = STATUS_META[task.status];
  const isActive = task.status === 'queued' || task.status === 'running';
  const progressPercent = Math.round(Math.min(1, Math.max(0, task.progress ?? 0)) * 100);
  const audioFormat = task.request.audioFormat ?? 'mp3';
  const { request } = task;

  return (
    <article className="border border-line bg-panel">
      <header className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-line px-4 py-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <StatusDot tone={meta.tone} className="mt-1.5" />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-medium">{getTitle(task)}</h3>
            <p className="mt-0.5 flex gap-3 text-xs text-dim">
              <span>{meta.label}</span>
              <time dateTime={new Date(task.createdAt).toISOString()}>{formatClock(task.createdAt)}</time>
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" onClick={onReuse} className="px-2 py-1 text-xs">
            复用参数
          </Button>
          <Button variant="danger" onClick={onRemove} className="px-2 py-1 text-xs">
            删除
          </Button>
        </div>
      </header>

      <div className="px-4 py-3">
        {isActive && (
          <div>
            <div className="flex items-center justify-between gap-3 text-xs text-dim">
              <span>{formatStage(task)}</span>
              <span className="font-mono">{formatPercent(task.progress)}</span>
            </div>
            <div
              role="progressbar"
              aria-label="生成进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              className="mt-1.5 h-1 w-full bg-line"
            >
              <div className="h-full bg-amber transition-[width]" style={{ width: `${progressPercent}%` }} />
            </div>
          </div>
        )}

        {task.status === 'failed' && (
          <p role="alert" className="text-sm text-rec">
            {task.error ?? '生成失败，推理服务未返回错误详情'}
          </p>
        )}

        {task.status === 'succeeded' &&
          (task.outputs.length > 0 ? (
            <div className="grid gap-3">
              {task.outputs.map((output) => (
                <div key={output.index}>
                  <TakePlayer
                    playerId={`${task.taskId}-${output.index}`}
                    output={output}
                    downloadName={`acestep-${task.taskId.slice(0, 8)}-take${output.index + 1}.${audioFormat}`}
                  />
                  <TakeAnalysis
                    taskId={task.taskId}
                    takeIndex={output.index}
                    backendKind={backendKind}
                    hasLyrics={output.lyrics.length > 0 || request.lyrics.length > 0}
                  />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-dim">任务已完成，但推理服务没有返回音频文件。</p>
          ))}

        <details className="mt-3 text-xs text-dim">
          <summary className="cursor-pointer hover:text-silk">请求详情</summary>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
            <SummaryItem label="方式" value={TASK_TYPE_LABELS[request.taskType] ?? request.taskType} />
            <SummaryItem label="模型" value={request.model.length > 0 ? request.model : '默认'} mono />
            <SummaryItem label="数量" value={request.batchSize === null ? '—' : String(request.batchSize)} mono />
            <SummaryItem label="格式" value={request.audioFormat ?? '—'} mono />
            <SummaryItem label="语言模型规划" value={request.thinking ? '开启' : '关闭'} />
            <SummaryItem label="参考音频" value={request.hasReferenceAudio ? '有' : '无'} />
            <SummaryItem label="源音频" value={request.hasSrcAudio ? '有' : '无'} />
            <SummaryItem
              label="目标时长"
              value={request.audioDuration === null ? '自动' : `${request.audioDuration} 秒`}
              mono
            />
          </dl>
          {request.lyrics.length > 0 && (
            <div className="mt-3">
              <p className="text-[11px] text-dim">提交的歌词</p>
              <pre className="mt-0.5 whitespace-pre-wrap font-sans text-sm leading-6 text-silk/90">
                {request.lyrics}
              </pre>
            </div>
          )}
        </details>
      </div>
    </article>
  );
}
