import { Suspense, lazy, useCallback, useMemo, useRef, useState } from 'react';
import { api, type TaskFiles } from './api/client';
import type { InferenceBackendKind, TaskView } from './api/types';
import { CreatePanel } from './components/CreatePanel';
import { TakesPanel } from './components/TakesPanel';
import { TopBar } from './components/TopBar';
import { StatusDot } from './components/ui/controls';
import { usePlatform } from './hooks/usePlatform';
import { isActiveTask, useTasks } from './hooks/useTasks';
import { applyTaskRequest, DEFAULT_TASK_FORM, type TaskFormState } from './lib/taskForm';

// 三个面板默认关闭：按需加载，减少首屏 JS 与初始化开销
const ServicePanel = lazy(() => import('./components/ServicePanel').then((module) => ({ default: module.ServicePanel })));
const TrainingPanel = lazy(() => import('./components/TrainingPanel').then((module) => ({ default: module.TrainingPanel })));
const CloudSettingsDialog = lazy(() =>
  import('./components/CloudSettingsDialog').then((module) => ({ default: module.CloudSettingsDialog })),
);

type MobileView = 'create' | 'takes';

/** 页签键盘导航：←/→ 循环切换，Home/End 跳到首尾 */
function handleTabKeyDown(
  event: React.KeyboardEvent<HTMLDivElement>,
  current: MobileView,
  onChange: (next: MobileView) => void,
): void {
  const order: MobileView[] = ['create', 'takes'];
  const index = order.indexOf(current);
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = order[(index + step + order.length) % order.length] ?? current;
    onChange(next);
    return;
  }
  if (event.key === 'Home') {
    event.preventDefault();
    onChange('create');
    return;
  }
  if (event.key === 'End') {
    event.preventDefault();
    onChange('takes');
  }
}

export function App() {
  const [form, setForm] = useState<TaskFormState>(DEFAULT_TASK_FORM);
  const [isServiceOpen, setIsServiceOpen] = useState(false);
  const [isTrainingOpen, setIsTrainingOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [mobileView, setMobileView] = useState<MobileView>('create');
  const formSectionRef = useRef<HTMLElement>(null);
  const takesSectionRef = useRef<HTMLElement>(null);

  const anyPanelOpen = isServiceOpen || isTrainingOpen || isSettingsOpen;
  const platform = usePlatform({ panelOpen: anyPanelOpen });
  const {
    tasks,
    isLoading,
    error,
    notice,
    showNotice,
    dismissNotice,
    submit,
    remove,
    removeMany,
    clear,
    refresh,
  } = useTasks();

  const activeCount = useMemo(() => tasks.filter(isActiveTask).length, [tasks]);
  const backendKind: InferenceBackendKind = platform.health?.upstream.backend ?? 'python';
  const models = useMemo(() => platform.models?.models ?? [], [platform.models]);

  const handleFormChange = useCallback((updater: (previous: TaskFormState) => TaskFormState) => {
    setForm(updater);
  }, []);

  const handleSubmit = useCallback(
    async (payload: Record<string, unknown>, files: TaskFiles) => {
      await submit(payload, files);
      // 移动端提交后自动切到走带，立刻看到排队进度
      if (window.matchMedia('(max-width: 1023px)').matches) {
        setMobileView('takes');
        showNotice('info', '任务已提交，进度可在「走带」查看');
        const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.requestAnimationFrame(() => {
          takesSectionRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
        });
      }
    },
    [submit, showNotice],
  );

  const handleReuse = useCallback(
    (task: TaskView) => {
      setForm((previous) => applyTaskRequest(previous, task.request));
      showNotice(
        'info',
        task.request.hasSrcAudio ? '已载入参数，音频编辑任务需要重新上传源音频' : '已载入参数，可以微调后重新生成',
      );
      const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
      if (window.matchMedia('(max-width: 1023px)').matches) {
        setMobileView('create');
        window.requestAnimationFrame(() => {
          formSectionRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
        });
      }
    },
    [showNotice],
  );

  const platformRefresh = platform.refresh;
  const handleSwitchBackend = useCallback(
    async (backend: InferenceBackendKind): Promise<void> => {
      await api.switchBackend(backend);
      await platformRefresh(true);
    },
    [platformRefresh],
  );

  const openService = useCallback(() => setIsServiceOpen((previous) => !previous), []);
  const openTraining = useCallback(() => setIsTrainingOpen((previous) => !previous), []);
  const openSettings = useCallback(() => setIsSettingsOpen((previous) => !previous), []);
  const closeService = useCallback(() => setIsServiceOpen(false), []);
  const closeTraining = useCallback(() => setIsTrainingOpen(false), []);
  const closeSettings = useCallback(() => setIsSettingsOpen(false), []);
  const onSaved = useCallback(() => void platformRefresh(true), [platformRefresh]);

  return (
    <div className="min-h-dvh overflow-x-clip bg-ink text-silk">
      <a
        href="#takes-heading"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-amber focus:px-3 focus:py-2 focus:text-sm focus:text-ink"
      >
        跳到走带列表
      </a>

      <TopBar
        health={platform.health}
        stats={platform.stats}
        activeCount={activeCount}
        isServiceOpen={isServiceOpen}
        isTrainingOpen={isTrainingOpen}
        isSettingsOpen={isSettingsOpen}
        onToggleService={openService}
        onToggleTraining={openTraining}
        onToggleSettings={openSettings}
      />

      {/* 移动端视图切换：一次只展示「生成」或「走带」，避免超长页面来回滚动；左右方向键切换 */}
      <div
        role="tablist"
        aria-label="移动端视图切换"
        className="grid grid-cols-2 gap-1 border-b border-line bg-ink px-4 py-1.5 lg:hidden"
        onKeyDown={(event) =>
          handleTabKeyDown(event, mobileView, (next) => {
            setMobileView(next);
            window.requestAnimationFrame(() => {
              document.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
            });
          })
        }
      >
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'create'}
          tabIndex={mobileView === 'create' ? 0 : -1}
          onClick={() => setMobileView('create')}
          className={`min-h-9 rounded-sm px-3 py-1.5 text-xs font-medium transition-colors ${
            mobileView === 'create' ? 'bg-amber text-ink' : 'text-dim hover:bg-panel-2 hover:text-silk'
          }`}
        >
          生成
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileView === 'takes'}
          tabIndex={mobileView === 'takes' ? 0 : -1}
          onClick={() => setMobileView('takes')}
          className={`inline-flex min-h-9 items-center justify-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-medium transition-colors ${
            mobileView === 'takes' ? 'bg-amber text-ink' : 'text-dim hover:bg-panel-2 hover:text-silk'
          }`}
        >
          走带
          <span className="font-mono text-[10px] opacity-80">
            {tasks.length}
            {activeCount > 0 ? ` · ${activeCount} 进行中` : ''}
          </span>
        </button>
      </div>

      <main className="mx-auto grid max-w-[1440px] grid-cols-1 items-start gap-6 px-4 py-6 lg:grid-cols-[minmax(0,30rem)_minmax(0,1fr)] lg:px-8">
        <section
          ref={formSectionRef}
          aria-labelledby="console-heading"
          className={`min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:pr-1 ${
            mobileView === 'create' ? '' : 'max-lg:hidden'
          }`}
        >
          <CreatePanel
            form={form}
            onFormChange={handleFormChange}
            onSubmit={handleSubmit}
            models={models}
            backendKind={backendKind}
            lmAvailable={platform.models?.llmInitialized ?? true}
            cloudAvailable={platform.health?.cloudLlm?.configured ?? false}
            cloudModel={platform.health?.cloudLlm?.model ?? ''}
            onOpenSettings={openSettings}
          />
        </section>

        <section
          ref={takesSectionRef}
          aria-labelledby="takes-heading"
          className={`min-w-0 scroll-mt-28 ${mobileView === 'takes' ? '' : 'max-lg:hidden'}`}
        >
          <TakesPanel
            tasks={tasks}
            isLoading={isLoading}
            error={error}
            onRemove={remove}
            onRemoveMany={removeMany}
            onClear={clear}
            onReuse={handleReuse}
            onRetry={() => void refresh()}
            backendKind={backendKind}
          />
        </section>
      </main>

      <Suspense fallback={null}>
        {isServiceOpen && (
          <ServicePanel
            isOpen={isServiceOpen}
            onClose={closeService}
            health={platform.health}
            stats={platform.stats}
            models={platform.models}
            error={platform.error}
            isLoading={platform.isLoading}
            onRefresh={platform.refresh}
            onSwitchModel={platform.switchModel}
            onSwitchBackend={handleSwitchBackend}
          />
        )}

        {isTrainingOpen && (
          <TrainingPanel isOpen={isTrainingOpen} onClose={closeTraining} backendKind={backendKind} />
        )}

        {isSettingsOpen && (
          <CloudSettingsDialog isOpen={isSettingsOpen} onClose={closeSettings} onSaved={onSaved} />
        )}
      </Suspense>

      {notice !== null && (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className="fixed right-4 bottom-4 left-4 z-40 flex items-start gap-3 rounded-sm border border-line bg-panel-2 px-4 py-3 shadow-2xl animate-slide-in-bottom sm:left-auto sm:max-w-sm"
        >
          <StatusDot
            tone={notice.tone === 'success' ? 'ok' : notice.tone === 'error' ? 'error' : 'busy'}
            className="mt-1.5"
          />
          <p className="flex-1 text-sm leading-5">{notice.message}</p>
          <button
            type="button"
            onClick={dismissNotice}
            aria-label="关闭提示"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-dim transition-colors hover:bg-panel hover:text-silk"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
