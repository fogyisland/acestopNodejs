import { useCallback, useMemo, useState } from 'react';
import { api, type TaskFiles } from './api/client';
import type { InferenceBackendKind, TaskView } from './api/types';
import { CloudSettingsDialog } from './components/CloudSettingsDialog';
import { CreatePanel } from './components/CreatePanel';
import { ServicePanel } from './components/ServicePanel';
import { TakesPanel } from './components/TakesPanel';
import { TopBar } from './components/TopBar';
import { TrainingPanel } from './components/TrainingPanel';
import { StatusDot } from './components/ui/controls';
import { usePlatform } from './hooks/usePlatform';
import { isActiveTask, useTasks } from './hooks/useTasks';
import { applyTaskRequest, DEFAULT_TASK_FORM, type TaskFormState } from './lib/taskForm';

export function App() {
  const [form, setForm] = useState<TaskFormState>(DEFAULT_TASK_FORM);
  const [isServiceOpen, setIsServiceOpen] = useState(false);
  const [isTrainingOpen, setIsTrainingOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const platform = usePlatform();
  const { tasks, isLoading, error, notice, showNotice, dismissNotice, submit, remove, clear, refresh } = useTasks();

  const activeCount = useMemo(() => tasks.filter(isActiveTask).length, [tasks]);

  const handleFormChange = useCallback((updater: (previous: TaskFormState) => TaskFormState) => {
    setForm(updater);
  }, []);

  const handleSubmit = useCallback(
    async (payload: Record<string, unknown>, files: TaskFiles) => {
      await submit(payload, files);
    },
    [submit],
  );

  const handleReuse = useCallback(
    (task: TaskView) => {
      setForm((previous) => applyTaskRequest(previous, task.request));
      showNotice('info', task.request.hasSrcAudio ? '已载入参数，音频编辑任务需要重新上传源音频' : '已载入参数');
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    },
    [showNotice],
  );

  const handleSwitchBackend = useCallback(async (backend: InferenceBackendKind): Promise<void> => {
    await api.switchBackend(backend);
    await platform.refresh();
  }, [platform]);

  return (
    <div className="min-h-dvh bg-ink text-silk">
      <a
        href="#takes-heading"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:bg-amber focus:px-3 focus:py-2 focus:text-sm focus:text-ink"
      >
        跳到走带列表
      </a>

      <TopBar
        health={platform.health}
        stats={platform.stats}
        activeCount={activeCount}
        isServiceOpen={isServiceOpen}
        onToggleService={() => setIsServiceOpen((previous) => !previous)}
        onToggleTraining={() => setIsTrainingOpen((previous) => !previous)}
        onToggleSettings={() => setIsSettingsOpen((previous) => !previous)}
      />

      <main className="mx-auto grid max-w-[1440px] items-start gap-6 px-4 py-6 lg:grid-cols-[minmax(0,30rem)_minmax(0,1fr)] lg:px-8">
        <section
          aria-labelledby="console-heading"
          className="lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto"
        >
          <CreatePanel
            form={form}
            onFormChange={handleFormChange}
            onSubmit={handleSubmit}
            models={platform.models?.models ?? []}
            backendKind={platform.health?.upstream.backend ?? 'python'}
            lmAvailable={platform.models?.llmInitialized ?? true}
            cloudAvailable={platform.health?.cloudLlm?.configured ?? false}
            cloudModel={platform.health?.cloudLlm?.model ?? ''}
            onOpenSettings={() => setIsSettingsOpen(true)}
          />
        </section>

        <section aria-labelledby="takes-heading">
          <TakesPanel
            tasks={tasks}
            isLoading={isLoading}
            error={error}
            onRemove={remove}
            onClear={clear}
            onReuse={handleReuse}
            onRetry={() => void refresh()}
            backendKind={platform.health?.upstream.backend ?? 'python'}
          />
        </section>
      </main>

      <ServicePanel
        isOpen={isServiceOpen}
        onClose={() => setIsServiceOpen(false)}
        health={platform.health}
        stats={platform.stats}
        models={platform.models}
        error={platform.error}
        isLoading={platform.isLoading}
        onRefresh={platform.refresh}
        onSwitchModel={platform.switchModel}
        onSwitchBackend={handleSwitchBackend}
      />

      <TrainingPanel
        isOpen={isTrainingOpen}
        onClose={() => setIsTrainingOpen(false)}
        backendKind={platform.health?.upstream.backend ?? 'python'}
      />

      <CloudSettingsDialog
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        onSaved={() => void platform.refresh()}
      />

      {notice !== null && (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className="fixed right-4 bottom-4 z-40 flex max-w-sm items-start gap-3 border border-line bg-panel-2 px-4 py-3 shadow-lg"
        >
          <StatusDot
            tone={notice.tone === 'success' ? 'ok' : notice.tone === 'error' ? 'error' : 'busy'}
            className="mt-1.5"
          />
          <p className="text-sm">{notice.message}</p>
          <button
            type="button"
            onClick={dismissNotice}
            aria-label="关闭提示"
            className="shrink-0 text-dim hover:text-silk"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
