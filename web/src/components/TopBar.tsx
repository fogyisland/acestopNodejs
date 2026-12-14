import type { PlatformHealth, StatsResponse } from '../api/types';
import { formatSeconds } from '../lib/format';
import { Button, StatusDot, type StatusTone } from './ui/controls';

interface TopBarProps {
  health: PlatformHealth | null;
  stats: StatsResponse | null;
  activeCount: number;
  isServiceOpen: boolean;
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
  onToggleService,
  onToggleTraining,
  onToggleSettings,
}: TopBarProps) {
  const service = resolveServiceState(health);

  return (
    <header className="sticky top-0 z-20 border-b border-line bg-ink/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 lg:px-8">
        <div className="flex items-baseline gap-3">
          <h1 className="text-lg font-semibold tracking-tight">ACE-Step 1.5</h1>
          <span className="font-mono text-[11px] text-dim">NODE 控制台</span>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-x-5 gap-y-2">
          {activeCount > 0 && (
            <span className="flex items-center gap-2 text-xs text-amber">
              <StatusDot tone="busy" className="animate-pulse" />
              正在生成 {activeCount} 个任务
            </span>
          )}

          <span className="flex items-center gap-2 text-xs">
            <StatusDot tone={service.tone} />
            <span>{service.label}</span>
            {service.backend.length > 0 && <span className="font-mono text-dim">{service.backend}</span>}
            {service.detail.length > 0 && <span className="hidden font-mono text-dim sm:inline">{service.detail}</span>}
          </span>

          {stats !== null && (
            <span className="hidden gap-4 font-mono text-xs text-dim md:flex">
              <span>
                队列 {stats.queueSize}/{stats.queueMaxSize}
              </span>
              <span>平均 {formatSeconds(stats.avgJobSeconds)}/首</span>
            </span>
          )}

          <Button variant="secondary" onClick={onToggleTraining} className="px-3 py-1.5 text-xs">
            训练
          </Button>
          <Button variant="secondary" onClick={onToggleSettings} className="px-3 py-1.5 text-xs">
            设置
          </Button>
          <Button variant="secondary" onClick={onToggleService} aria-expanded={isServiceOpen} className="px-3 py-1.5 text-xs">
            服务
          </Button>
        </div>
      </div>
    </header>
  );
}
