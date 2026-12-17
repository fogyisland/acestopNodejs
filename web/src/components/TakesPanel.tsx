import { Download, Plus, Search, Sparkles, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { InferenceBackendKind, TaskStatus, TaskView } from '../api/types';
import { downloadTextFile, timestampedFilename } from '../lib/download';
import { formatDuration } from '../lib/format';
import { TaskCard } from './TaskCard';
import { Button } from './ui/controls';

const CONFIRM_TIMEOUT_MS = 3_000;
/** 每次渲染的任务卡片上限：避免一次挂载大量播放器/音频节点，用户可点「显示更多」加载 */
const PAGE_SIZE = 20;

type FilterValue = 'all' | 'active' | 'succeeded' | 'failed';

const FILTER_OPTIONS: Array<{ value: FilterValue; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '进行中' },
  { value: 'succeeded', label: '已完成' },
  { value: 'failed', label: '失败' },
];

function matchesFilter(task: TaskView, filter: FilterValue): boolean {
  if (filter === 'all') return true;
  if (filter === 'active') return task.status === 'queued' || task.status === 'running';
  return task.status === (filter as TaskStatus);
}

function matchesQuery(task: TaskView, query: string): boolean {
  if (query.length === 0) return true;
  const needle = query.toLowerCase();
  const { request } = task;
  return (
    request.sampleQuery.toLowerCase().includes(needle) ||
    request.prompt.toLowerCase().includes(needle) ||
    request.lyrics.toLowerCase().includes(needle) ||
    request.model.toLowerCase().includes(needle) ||
    task.taskId.toLowerCase().includes(needle)
  );
}

interface TakesPanelProps {
  tasks: TaskView[];
  isLoading: boolean;
  error: string | null;
  onRemove: (taskId: string) => void;
  onRemoveMany: (taskIds: string[]) => void;
  onClear: () => void;
  onReuse: (task: TaskView) => void;
  onRetry: () => void;
  backendKind: InferenceBackendKind;
}

/** 走带列表：按创建时间倒序展示所有任务，支持搜索、状态筛选、批量选择与导出 */
export function TakesPanel({
  tasks,
  isLoading,
  error,
  onRemove,
  onRemoveMany,
  onClear,
  onReuse,
  onRetry,
  backendKind,
}: TakesPanelProps) {
  const [isConfirmingClear, setIsConfirmingClear] = useState(false);
  const [isConfirmingBatch, setIsConfirmingBatch] = useState(false);
  const [filter, setFilter] = useState<FilterValue>('all');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [exportMode, setExportMode] = useState<'full' | 'lyrics' | 'params'>('full');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  // 搜索输入防抖：避免每敲一个字就对全部任务跑过滤
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 150);
    return () => window.clearTimeout(timer);
  }, [query]);

  // 筛选/搜索变化时回到第一页
  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [filter, debouncedQuery]);

  useEffect(() => {
    if (!isConfirmingClear) return;
    const timer = window.setTimeout(() => setIsConfirmingClear(false), CONFIRM_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [isConfirmingClear]);

  useEffect(() => {
    if (!isConfirmingBatch) return;
    const timer = window.setTimeout(() => setIsConfirmingBatch(false), CONFIRM_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [isConfirmingBatch]);

  // 任务被删除或清空后，把已选集合里失效的 ID 剔除
  useEffect(() => {
    setSelectedIds((previous) => {
      if (previous.size === 0) return previous;
      let changed = false;
      const next = new Set<string>();
      for (const task of tasks) {
        if (previous.has(task.taskId)) next.add(task.taskId);
        else changed = true;
      }
      return next.size === previous.size && !changed ? previous : next;
    });
  }, [tasks]);

  const counts = useMemo(() => {
    let active = 0;
    let succeeded = 0;
    let failed = 0;
    let outputs = 0;
    let duration = 0;
    for (const task of tasks) {
      if (task.status === 'queued' || task.status === 'running') active += 1;
      else if (task.status === 'succeeded') succeeded += 1;
      else failed += 1;
      outputs += task.outputs.length;
      for (const output of task.outputs) {
        if (output.metas.duration !== null && output.metas.duration > 0) duration += output.metas.duration;
      }
    }
    return { all: tasks.length, active, succeeded, failed, outputs, duration };
  }, [tasks]);

  const visibleTasks = useMemo(() => {
    const trimmed = debouncedQuery.trim();
    return tasks.filter((task) => matchesFilter(task, filter) && matchesQuery(task, trimmed));
  }, [tasks, filter, debouncedQuery]);

  const totalOutputs = counts.outputs;
  const totalDuration = counts.duration;
  const renderedTasks = useMemo(() => visibleTasks.slice(0, visibleLimit), [visibleTasks, visibleLimit]);
  const hasMoreTasks = visibleTasks.length > renderedTasks.length;

  const selectedInView = useMemo(
    () => visibleTasks.filter((task) => selectedIds.has(task.taskId)).map((task) => task.taskId),
    [visibleTasks, selectedIds],
  );
  const allVisibleSelected = visibleTasks.length > 0 && selectedInView.length === visibleTasks.length;

  const toggleSelect = useCallback((taskId: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
    setIsConfirmingBatch(false);
  }, []);

  const toggleSelectAllVisible = useCallback(() => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (allVisibleSelected) {
        for (const task of visibleTasks) next.delete(task.taskId);
      } else {
        for (const task of visibleTasks) next.add(task.taskId);
      }
      return next;
    });
    setIsConfirmingBatch(false);
  }, [allVisibleSelected, visibleTasks]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setIsConfirmingBatch(false);
  }, []);

  const handleRemoveMany = (): void => {
    if (selectedInView.length === 0) return;
    if (!isConfirmingBatch) {
      setIsConfirmingBatch(true);
      return;
    }
    setIsConfirmingBatch(false);
    onRemoveMany(selectedInView);
    setSelectedIds(new Set());
  };

  const handleClear = (): void => {
    if (!isConfirmingClear) {
      setIsConfirmingClear(true);
      return;
    }
    setIsConfirmingClear(false);
    setSelectedIds(new Set());
    onClear();
  };

  const handleExport = (): void => {
    if (exportMode === 'lyrics') {
      const lines: string[] = [];
      for (const task of visibleTasks) {
        const title = task.request.sampleQuery || task.request.prompt || task.taskId.slice(0, 8);
        for (const output of task.outputs) {
          const lyrics = output.lyrics.length > 0 ? output.lyrics : task.request.lyrics;
          if (lyrics.length === 0) continue;
          lines.push(`### ${title} · Take ${output.index + 1}`, '', lyrics, '');
        }
      }
      downloadTextFile(
        timestampedFilename('acestep-lyrics', '.md'),
        lines.length > 0 ? lines.join('\n') : '# 没有可导出的歌词\n',
        'text/markdown',
      );
      return;
    }
    if (exportMode === 'params') {
      const params = visibleTasks.map((task) => ({
        taskId: task.taskId,
        status: task.status,
        createdAt: task.createdAt,
        request: task.request,
        error: task.error,
      }));
      downloadTextFile(
        timestampedFilename('acestep-params', '.json'),
        JSON.stringify({ exportedAt: new Date().toISOString(), total: params.length, tasks: params }, null, 2),
      );
      return;
    }
    const payload = {
      exportedAt: new Date().toISOString(),
      total: visibleTasks.length,
      tasks: visibleTasks.map((task) => ({
        taskId: task.taskId,
        status: task.status,
        createdAt: task.createdAt,
        request: task.request,
        error: task.error,
        outputs: task.outputs.map((output) => ({
          index: output.index,
          audioUrl: output.audioUrl,
          prompt: output.prompt,
          lyrics: output.lyrics,
          metas: output.metas,
          seedValue: output.seedValue,
          ditModel: output.ditModel,
          lmModel: output.lmModel,
        })),
      })),
    };
    downloadTextFile(timestampedFilename('acestep-tasks', '.json'), JSON.stringify(payload, null, 2));
  };

  const hasSelection = selectedInView.length > 0;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="takes-heading" className="text-base font-semibold">
            走带
            <span className="ml-2 font-mono text-xs font-normal text-dim">{tasks.length}</span>
          </h2>
          {totalDuration > 0 && (
            <span className="font-mono text-[11px] text-dim">
              共 {totalOutputs} 条 · {formatDuration(totalDuration)}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-auto">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-dim/70"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索描述、歌词或模型…"
              aria-label="搜索走带任务"
              className="h-8 w-full rounded-sm border border-line bg-ink pr-2.5 pl-8 text-xs text-silk placeholder:text-dim/60 focus:border-amber sm:w-56"
            />
          </div>
          {tasks.length > 0 && (
            <select
              value={exportMode}
              onChange={(event) => setExportMode(event.target.value as 'full' | 'lyrics' | 'params')}
              aria-label="导出内容"
              className="h-8 rounded-sm border border-line bg-ink px-2 pr-7 text-xs text-silk transition-colors hover:border-silk/30 focus:border-amber focus:outline-none"
              title="选择导出内容"
            >
              <option value="full">全部 JSON</option>
              <option value="lyrics">仅歌词 MD</option>
              <option value="params">仅参数 JSON</option>
            </select>
          )}
          {tasks.length > 0 && (
            <Button
              variant="ghost"
              onClick={handleExport}
              className="min-h-8 px-2.5 py-1 text-xs"
              title="把当前筛选结果导出为文件"
            >
              <Download aria-hidden="true" className="size-3.5" />
              <span className="hidden sm:inline">导出</span>
            </Button>
          )}
          {tasks.length > 0 && (
            <Button variant={isConfirmingClear ? 'danger' : 'ghost'} onClick={handleClear} className="min-h-8 px-2.5 py-1 text-xs">
              <Trash2 aria-hidden="true" className="size-3.5" />
              {isConfirmingClear ? '再点一次确认清空' : '清空历史'}
            </Button>
          )}
        </div>
      </div>

      {tasks.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="按状态筛选" className="inline-flex flex-wrap rounded-sm border border-line bg-ink p-0.5">
            {FILTER_OPTIONS.map((option) => {
              const isSelected = filter === option.value;
              const count = counts[option.value];
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setFilter(option.value)}
                  className={`inline-flex min-h-8 items-center gap-1.5 rounded-sm px-2.5 py-1 text-xs transition-colors ${
                    isSelected ? 'bg-amber font-medium text-ink' : 'text-dim hover:text-silk'
                  }`}
                >
                  {option.label}
                  <span className={`font-mono text-[10px] tabular-nums ${isSelected ? 'text-ink/70' : 'text-dim/70'}`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {visibleTasks.length > 0 && (
            <button
              type="button"
              onClick={toggleSelectAllVisible}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-sm px-2 py-1 text-xs text-dim transition-colors hover:text-silk"
            >
              <span
                aria-hidden="true"
                className={`flex size-4 items-center justify-center rounded-[3px] border text-[10px] ${
                  allVisibleSelected ? 'border-amber bg-amber text-ink' : 'border-line bg-ink'
                }`}
              >
                {allVisibleSelected ? '✓' : ''}
              </span>
              全选当前列表
            </button>
          )}
        </div>
      )}

      {hasSelection && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-sm border border-amber/40 bg-amber/5 px-3 py-2 text-xs animate-fade-in">
          <span className="text-silk">
            已选 <span className="font-mono text-amber">{selectedInView.length}</span> 项
            {(filter !== 'all' || query.trim().length > 0) && (
              <span className="ml-1.5 text-[11px] text-dim">（仅作用于当前筛选结果）</span>
            )}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              variant={isConfirmingBatch ? 'danger' : 'secondary'}
              onClick={handleRemoveMany}
              className="min-h-8 px-2.5 py-1 text-xs"
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
              {isConfirmingBatch ? '再点一次确认删除' : '删除所选'}
            </Button>
            <Button variant="ghost" onClick={clearSelection} className="min-h-8 px-2 py-1 text-xs">
              <X aria-hidden="true" className="size-3.5" />
              取消
            </Button>
          </div>
        </div>
      )}

      {error !== null && (
        <div role="alert" className="mt-4 border border-rec/40 bg-rec/10 px-3 py-2 text-sm text-rec">
          <p>{error}</p>
          <Button variant="ghost" onClick={onRetry} className="mt-1 px-2 py-1 text-xs">
            重新加载
          </Button>
        </div>
      )}

      {isLoading && tasks.length === 0 && (
        <div className="mt-4 grid gap-3">
          {[0, 1].map((index) => (
            <div key={index} className="animate-pulse border border-line bg-panel p-4">
              <div className="flex items-center gap-3">
                <span className="size-2 rounded-full bg-line" />
                <span className="h-3.5 w-40 rounded-sm bg-line" />
                <span className="ml-auto h-3 w-16 rounded-sm bg-line" />
              </div>
              <div className="mt-4 h-10 rounded-sm bg-ink" />
            </div>
          ))}
          <p className="text-xs text-dim">正在加载历史…</p>
        </div>
      )}

      {!isLoading && error === null && tasks.length === 0 && (
        <div className="mt-4 flex flex-col items-center border border-dashed border-line bg-panel/60 px-4 py-12 text-center">
          <span className="flex size-11 items-center justify-center rounded-full border border-line bg-ink text-amber">
            <Sparkles aria-hidden="true" className="size-5" />
          </span>
          <p className="mt-3 text-sm font-medium">还没有录音</p>
          <p className="mt-1 max-w-xs text-xs leading-5 text-dim">
            在左侧描述你想要的歌，生成结果会出现在这里。可以先点「随机示例」找找灵感。
          </p>
        </div>
      )}

      {tasks.length > 0 && visibleTasks.length === 0 && (
        <div className="mt-4 flex flex-col items-center border border-dashed border-line bg-panel/60 px-4 py-10 text-center">
          <p className="text-sm text-dim">没有符合当前筛选条件的任务</p>
          <Button
            variant="ghost"
            className="mt-2 px-2 py-1 text-xs"
            onClick={() => {
              setFilter('all');
              setQuery('');
            }}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            清除筛选
          </Button>
        </div>
      )}

      {visibleTasks.length > 0 && (
        <div className="mt-4 grid grid-cols-1 gap-4">
          {renderedTasks.map((task) => (
            <TaskCard
              key={task.taskId}
              task={task}
              onRemove={onRemove}
              onReuse={onReuse}
              backendKind={backendKind}
              isSelected={selectedIds.has(task.taskId)}
              onToggleSelect={toggleSelect}
            />
          ))}
          {hasMoreTasks && (
            <div className="flex justify-center pt-1">
              <Button
                variant="secondary"
                className="min-h-9 px-4 py-1.5 text-xs"
                onClick={() => setVisibleLimit((previous) => previous + PAGE_SIZE)}
              >
                显示更多（剩余 {visibleTasks.length - renderedTasks.length} 条）
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
