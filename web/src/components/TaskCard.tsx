import type { InferenceBackendKind, TaskStatus, TaskView } from '../api/types';
import { formatClock, formatPercent } from '../lib/format';
import { TakeAnalysis } from './TakeAnalysis';
import { TakePlayer } from './TakePlayer';
import { Button, StatusDot, type StatusTone } from './ui/controls';
import { memo } from 'react';
import { Copy, RotateCcw, Trash2 } from 'lucide-react';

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
  starting: '正在准备',
  lm: '语言模型规划',
  synth: '正在合成音频',
  saving: '正在保存',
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
  onRemove: (taskId: string) => void;
  onReuse: (task: TaskView) => void;
  backendKind: InferenceBackendKind;
  isSelected?: boolean;
  onToggleSelect?: (taskId: string) => void;
}

/** 一条任务：状态、进度、生成结果与请求详情；可勾选以批量操作 */
function TaskCardInner({
  task,
  onRemove,
  onReuse,
  backendKind,
  isSelected = false,
  onToggleSelect,
}: TaskCardProps) {
  const handleRemove = () => onRemove(task.taskId);
  const handleReuse = () => onReuse(task);
  const handleToggle = () => onToggleSelect?.(task.taskId);
  const meta = STATUS_META[task.status];
  const isActive = task.status === 'queued' || task.status === 'running';
  const progressPercent = Math.round(Math.min(1, Math.max(0, task.progress ?? 0)) * 100);
  const audioFormat = task.request.audioFormat ?? 'mp3';
  const { request } = task;
  const title = getTitle(task);

  return (
    <article
      className={`border bg-panel transition-colors ${
        isSelected
          ? 'border-amber/70 shadow-[inset_2px_0_0_var(--color-amber)]'
          : isActive
            ? 'border-amber/40 shadow-[inset_2px_0_0_var(--color-amber)]'
            : 'border-line hover:border-silk/20'
      }`}
    >
      <header className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-line px-4 py-3">
        <div className="flex min-w-0 flex-1 basis-48 items-start gap-2.5">
          {onToggleSelect !== undefined && (
            <label
              className={`mt-0.5 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors ${
                isSelected ? 'border-amber bg-amber' : 'border-line bg-ink hover:border-silk/40'
              }`}
              title={isSelected ? '取消选择' : '选择此任务'}
            >
              <input
                type="checkbox"
                checked={isSelected}
                onChange={handleToggle}
                aria-label={`选择任务 ${title}`}
                className={`size-3.5 cursor-pointer ${isSelected ? 'accent-ink' : 'accent-amber'}`}
              />
            </label>
          )}
          <StatusDot tone={meta.tone} className={`mt-1.5 ${isActive ? 'animate-pulse' : ''}`} />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-medium" title={title}>
              {title}
            </h3>
            <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-dim">
              <span>{meta.label}</span>
              <time dateTime={new Date(task.createdAt).toISOString()}>{formatClock(task.createdAt)}</time>
              {task.outputs.length > 0 && <span className="font-mono">{task.outputs.length} 条结果</span>}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-0.5 max-sm:w-full max-sm:justify-end">
          <Button variant="ghost" onClick={handleReuse} className="min-h-8 px-2 py-1 text-xs" title="把这条任务的参数载入左侧表单">
            <RotateCcw aria-hidden="true" className="size-3.5" />
            复用参数
          </Button>
          <Button
            variant="danger"
            onClick={handleRemove}
            className="min-h-8 px-2 py-1 text-xs"
            aria-label={`删除任务 ${title}`}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
            删除
          </Button>
        </div>
      </header>

      <div className="px-4 py-3">
        {isActive && (
          <div>
            <div className="flex items-center justify-between gap-3 text-xs text-dim">
              <span>{formatStage(task)}</span>
              <span className="font-mono tabular-nums text-amber">{formatPercent(task.progress)}</span>
            </div>
            <div
              role="progressbar"
              aria-label="生成进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-line"
            >
              <div
                className="h-full rounded-full bg-amber transition-[width] duration-500 ease-out"
                style={{ width: `${Math.max(progressPercent, 2)}%` }}
              />
            </div>
          </div>
        )}

        {task.status === 'failed' && (
          <div className="flex items-start gap-2 rounded-sm border border-rec/30 bg-rec/5 px-3 py-2">
            <p role="alert" className="text-sm leading-6 text-rec">
              {task.error ?? '生成失败，推理服务未返回错误详情'}
            </p>
            <Button variant="ghost" className="ml-auto min-h-8 shrink-0 px-2 py-1 text-xs" onClick={handleReuse}>
              <Copy aria-hidden="true" className="size-3.5" />
              复用参数
            </Button>
          </div>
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

        <details className="group mt-3 text-xs text-dim">
          <summary className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 py-1 hover:text-silk">
            <span className="transition-transform group-open:rotate-90">›</span>
            请求详情
          </summary>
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
              <pre className="mt-0.5 max-h-48 overflow-y-auto whitespace-pre-wrap font-sans text-sm leading-6 text-silk/90">
                {request.lyrics}
              </pre>
            </div>
          )}
        </details>
      </div>
    </article>
  );
}

export const TaskCard = memo(TaskCardInner);
