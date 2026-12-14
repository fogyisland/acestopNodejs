import { useEffect, useState } from 'react';
import type { InferenceBackendKind, TaskView } from '../api/types';
import { TaskCard } from './TaskCard';
import { Button } from './ui/controls';

const CONFIRM_TIMEOUT_MS = 3_000;

interface TakesPanelProps {
  tasks: TaskView[];
  isLoading: boolean;
  error: string | null;
  onRemove: (taskId: string) => Promise<void>;
  onClear: () => Promise<void>;
  onReuse: (task: TaskView) => void;
  onRetry: () => void;
  backendKind: InferenceBackendKind;
}

/** 走带列表：按创建时间倒序展示所有任务 */
export function TakesPanel({ tasks, isLoading, error, onRemove, onClear, onReuse, onRetry, backendKind }: TakesPanelProps) {
  const [isConfirmingClear, setIsConfirmingClear] = useState(false);

  useEffect(() => {
    if (!isConfirmingClear) return;
    const timer = window.setTimeout(() => setIsConfirmingClear(false), CONFIRM_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [isConfirmingClear]);

  const handleClear = (): void => {
    if (!isConfirmingClear) {
      setIsConfirmingClear(true);
      return;
    }
    setIsConfirmingClear(false);
    void onClear();
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="takes-heading" className="text-base font-semibold">
          走带
          <span className="ml-2 font-mono text-xs font-normal text-dim">{tasks.length}</span>
        </h2>
        {tasks.length > 0 && (
          <Button variant={isConfirmingClear ? 'danger' : 'ghost'} onClick={handleClear} className="px-2 py-1 text-xs">
            {isConfirmingClear ? '再点一次确认清空' : '清空历史'}
          </Button>
        )}
      </div>

      {error !== null && (
        <div role="alert" className="mt-4 border border-rec/40 bg-rec/10 px-3 py-2 text-sm text-rec">
          <p>{error}</p>
          <Button variant="ghost" onClick={onRetry} className="mt-1 px-2 py-1 text-xs">
            重新加载
          </Button>
        </div>
      )}

      {isLoading && tasks.length === 0 && <p className="mt-4 text-sm text-dim">正在加载历史…</p>}

      {!isLoading && error === null && tasks.length === 0 && (
        <div className="mt-4 border border-line bg-panel px-4 py-10 text-center">
          <p className="text-sm font-medium">还没有录音</p>
          <p className="mt-1 text-sm text-dim">在左侧描述你想要的歌，生成结果会出现在这里。</p>
        </div>
      )}

      {tasks.length > 0 && (
        <div className="mt-4 grid gap-4">
          {tasks.map((task) => (
            <TaskCard
              key={task.taskId}
              task={task}
              onRemove={() => void onRemove(task.taskId)}
              onReuse={() => onReuse(task)}
              backendKind={backendKind}
            />
          ))}
        </div>
      )}
    </div>
  );
}
