import type { PlatformHealth, StatsResponse } from '../api/types';
import { formatSeconds } from '../lib/format';
import { GraduationCap, Settings, SlidersHorizontal } from 'lucide-react';
import { Button, StatusDot, type StatusTone } from './ui/controls';

interface TopBarProps {
  health: PlatformHealth | null;
  stats: StatsResponse | null;
  activeCount: number;
  isServiceOpen: boolean;
  isTrainingOpen?: boolean;
  isSettingsOpen?: boolean;
  onToggleService: () => void;
  onToggleTraining: () => void;
  onToggleSettings: () => void;
}

function resolveServiceState(health: PlatformHealth | null): { tone: StatusTone; label: string; detail: string; backend: string } {
  if (health === null) {
    return { tone: 'busy', label: '正在连接推理服务', detail: '', backend: '' };
  }
  const backend = health.upstream.backend === 'cpp' ? 'C++' : 'Python';
  if (!health.upstream.reachable) {
    return { tone: 'error', label: '推理服务离线', detail: '', backend };
  }
  const model = health.upstream.loadedModel;
  return { tone: 'ok', label: '推理服务在线', detail: model ?? '', backend };
}

/** 顶栏：品牌、推理服务状态、队列读数与服务面板入口 */
export function TopBar({
  health,
  stats,
  activeCount,
  isServiceOpen,
  isTrainingOpen = false,
  isSettingsOpen = false,
  onToggleService,
  onToggleTraining,
  onToggleSettings,
}: TopBarProps) {
  const service = resolveServiceState(health);

  return (
    <header className="sticky top-0 z-20 border-b border-line bg-ink/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 lg:px-8">
        <div className="flex items-baseline gap-2.5">
          <h1 className="text-base font-semibold tracking-tight sm:text-lg">ACE-Step 1.5</h1>
          <span className="rounded-sm border border-line/80 px-1.5 py-0.5 font-mono text-[10px] text-dim">NODE 控制台</span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 sm:gap-x-4">
          {activeCount > 0 && (
            <span className="inline-flex items-center gap-2 rounded-sm border border-amber/30 bg-amber/10 px-2 py-1 text-xs text-amber">
              <StatusDot tone="busy" className="animate-pulse" />
              正在生成 {activeCount} 个任务
            </span>
          )}

          <span className="flex items-center gap-2 text-xs" title={service.detail.length > 0 ? `已加载模型：${service.detail}` : service.label}>
            <StatusDot tone={service.tone} />
            <span className="max-sm:hidden">{service.label}</span>
            {service.backend.length > 0 && (
              <span className="rounded-sm border border-line bg-panel px-1.5 py-0.5 font-mono text-[10px] text-dim">
                {service.backend}
              </span>
            )}
          </span>

          {stats !== null && (
            <span className="hidden gap-4 font-mono text-xs text-dim md:flex">
              <span title="排队 / 队列上限">
                队列 {stats.queueSize}/{stats.queueMaxSize}
              </span>
              <span title="平均单首耗时">平均 {formatSeconds(stats.avgJobSeconds)}/首</span>
            </span>
          )}

          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              onClick={onToggleTraining}
              aria-label={isTrainingOpen ? '关闭训练面板' : '打开训练面板'}
              aria-expanded={isTrainingOpen}
              className="size-9 justify-center px-0 sm:h-auto sm:w-auto sm:size-auto sm:px-2.5 sm:py-1.5"
            >
              <GraduationCap aria-hidden="true" className="size-3.5" />
              <span className="hidden sm:inline">训练</span>
            </Button>
            <Button
              variant={isSettingsOpen ? 'secondary' : 'ghost'}
              onClick={onToggleSettings}
              aria-label={isSettingsOpen ? '关闭云端模型设置' : '打开云端模型设置'}
              aria-expanded={isSettingsOpen}
              className="size-9 justify-center px-0 sm:h-auto sm:w-auto sm:size-auto sm:px-2.5 sm:py-1.5"
            >
              <Settings aria-hidden="true" className="size-3.5" />
              <span className="hidden sm:inline">设置</span>
            </Button>
            <Button
              variant={isServiceOpen ? 'secondary' : 'ghost'}
              onClick={onToggleService}
              aria-label={isServiceOpen ? '关闭服务面板' : '打开服务面板'}
              aria-expanded={isServiceOpen}
              className="size-9 justify-center px-0 sm:h-auto sm:w-auto sm:size-auto sm:px-2.5 sm:py-1.5"
            >
              <SlidersHorizontal aria-hidden="true" className="size-3.5" />
              服务
            </Button>
          </div>
        </div>
      </div>
    </header>
  );
}
