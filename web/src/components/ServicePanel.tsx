import { RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { toErrorMessage } from '../api/client';
import type { InferenceBackendKind, ModelsResponse, PlatformHealth, StatsResponse } from '../api/types';
import { formatSeconds } from '../lib/format';
import { LoraSection } from './LoraSection';
import { Button, Overlay, SectionLabel, Spinner, StatusDot } from './ui/controls';

const BACKEND_LABELS: Record<InferenceBackendKind, string> = {
  python: 'Python（官方 acestep-api）',
  cpp: 'C++（ace-server）',
};

interface ServicePanelProps {
  isOpen: boolean;
  onClose: () => void;
  health: PlatformHealth | null;
  stats: StatsResponse | null;
  models: ModelsResponse | null;
  error: string | null;
  isLoading: boolean;
  onRefresh: (forceDetails?: boolean) => Promise<void>;
  onSwitchModel: (modelName: string) => Promise<unknown>;
  /** 切换推理后端（python / cpp），完成后回调刷新状态 */
  onSwitchBackend: (backend: InferenceBackendKind) => Promise<void>;
}

function Readout({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] text-dim">{label}</dt>
      <dd className="font-mono text-xs text-silk">{value}</dd>
    </div>
  );
}

/** 服务面板：推理服务状态、队列统计与模型切换 */
export function ServicePanel({
  isOpen,
  onClose,
  health,
  stats,
  models,
  error,
  isLoading,
  onRefresh,
  onSwitchModel,
  onSwitchBackend,
}: ServicePanelProps) {
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [switchMessage, setSwitchMessage] = useState<string | null>(null);
  const [switchingBackend, setSwitchingBackend] = useState<InferenceBackendKind | null>(null);

  const handleConfirmSwitch = async (): Promise<void> => {
    if (pendingModel === null) return;
    const modelName = pendingModel;
    setSwitchingModel(modelName);
    setSwitchError(null);
    setSwitchMessage(null);
    try {
      await onSwitchModel(modelName);
      setSwitchMessage(`已切换到 ${modelName}`);
    } catch (caught) {
      setSwitchError(toErrorMessage(caught));
    } finally {
      setSwitchingModel(null);
      setPendingModel(null);
    }
  };

  if (!isOpen) return null;

  const upstream = health?.upstream;
  const currentBackend: InferenceBackendKind = upstream?.backend ?? 'python';
  const otherBackend: InferenceBackendKind = currentBackend === 'python' ? 'cpp' : 'python';
  const platformAddress =
    health?.platform.host !== undefined && health?.platform.port !== undefined
      ? `http://${health.platform.host}:${health.platform.port}`
      : null;

  const handleSwitchBackend = async (): Promise<void> => {
    setSwitchingBackend(otherBackend);
    setSwitchError(null);
    setSwitchMessage(null);
    try {
      await onSwitchBackend(otherBackend);
      setSwitchMessage(`已切换到 ${BACKEND_LABELS[otherBackend]}`);
    } catch (caught) {
      setSwitchError(toErrorMessage(caught));
    } finally {
      setSwitchingBackend(null);
    }
  };

  return (
    <Overlay onClose={onClose} labelledBy="service-panel-title" variant="drawer">
      <aside className="grid gap-0">
        <div className="flex items-center justify-between gap-4">
          <h2 id="service-panel-title" className="text-base font-semibold">
            服务
          </h2>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              onClick={() => void onRefresh(true)}
              disabled={isLoading}
              className="px-2 py-1 text-xs"
              title="刷新服务状态"
            >
              {isLoading ? <Spinner className="size-3" /> : <RefreshCw aria-hidden="true" className="size-3" />}
              刷新
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭服务面板"
              className="rounded-sm p-1.5 text-dim transition-colors hover:bg-panel-2 hover:text-silk"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
        </div>

        <section className="mt-5 grid gap-3">
          <SectionLabel>推理服务</SectionLabel>
          {upstream === undefined && <p className="text-sm text-dim">正在检测…</p>}

          {upstream?.reachable === true && (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-sm border border-line bg-ink p-3">
              <div>
                <dt className="text-[11px] text-dim">状态</dt>
                <dd className="flex items-center gap-2 text-xs text-silk">
                  <StatusDot tone="ok" />
                  在线
                </dd>
              </div>
              <Readout label="推理后端" value={upstream.backend === 'cpp' ? 'C++（ace-server）' : 'Python（acestep-api）'} />
              <Readout label="响应耗时" value={`${upstream.latencyMs} ms`} />
              <Readout label="DiT 模型" value={upstream.loadedModel ?? '未加载'} />
              <Readout
                label="语言模型"
                value={upstream.loadedLmModel ?? (upstream.llmInitialized === true ? '已加载' : '未加载')}
              />
              <Readout label="平台 API" value={platformAddress ?? '本机'} />
              <Readout label="推理服务" value={upstream.address ?? '本机'} />
              <Readout
                label="云端模型"
                value={
                  health?.cloudLlm?.configured === true
                    ? `已配置 · ${health.cloudLlm.model}`
                    : '未配置（歌词扩展退回规则整理）'
                }
              />
            </dl>
          )}

          {upstream?.reachable === false && (
            <div role="alert" className="border border-rec/40 bg-rec/10 px-3 py-2 text-sm text-rec">
              <p>{upstream.error?.message ?? '推理服务不可用'}</p>
              <p className="mt-1 text-xs text-silk/80">
                {upstream.backend === 'cpp'
                  ? 'C++ 推理进程会在下一次生成时自动拉起。部署步骤见 docs/DEPLOY_ACESTEP_CPP.md。'
                  : '请先启动 acestep-api（默认 http://127.0.0.1:8001），再点“刷新”。部署步骤见 docs/DEPLOY_ACESTEP.md。'}
              </p>
            </div>
          )}

          {error !== null && (
            <p role="alert" className="text-sm text-rec">
              {error}
            </p>
          )}
        </section>

        <section className="mt-6 grid gap-3">
          <SectionLabel>队列</SectionLabel>
          {stats === null ? (
            <p className="text-sm text-dim">暂无数据</p>
          ) : (
            <dl className="grid grid-cols-3 gap-3 sm:grid-cols-5">
              <Readout label="排队" value={String(stats.jobs.queued ?? 0)} />
              <Readout label="生成中" value={String(stats.jobs.running ?? 0)} />
              <Readout label="成功" value={String(stats.jobs.succeeded ?? 0)} />
              <Readout label="失败" value={String(stats.jobs.failed ?? 0)} />
              <Readout label="平均耗时" value={formatSeconds(stats.avgJobSeconds)} />
            </dl>
          )}
        </section>

        <section className="mt-6 grid gap-3">
          <SectionLabel>模型</SectionLabel>
          {models === null && <p className="text-sm text-dim">暂无数据</p>}
          {models !== null && models.models.length === 0 && (
            <p className="text-sm text-dim">推理服务没有报告可用的 DiT 模型。</p>
          )}

          {models !== null && models.models.length > 0 && (
            <ul className="grid gap-2">
              {models.models.map((model) => (
                <li key={model.name} className={`rounded-sm border p-3 ${model.isLoaded ? 'border-signal/30 bg-ink' : 'border-line bg-ink'}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 font-mono text-sm text-silk">
                        <StatusDot tone={model.isLoaded ? 'ok' : 'idle'} />
                        {model.name}
                      </p>
                      <p className="mt-1 text-xs text-dim">
                        {model.isLoaded ? '已加载' : '未加载'}
                        {model.isDefault ? '，默认' : ''}
                      </p>
                      {model.supportedTaskTypes.length > 0 && (
                        <p className="mt-1 text-[11px] text-dim">支持：{model.supportedTaskTypes.join('、')}</p>
                      )}
                    </div>
                    {!model.isLoaded && (
                      <Button
                        variant="secondary"
                        className="shrink-0 px-2 py-1 text-xs"
                        disabled={switchingModel !== null}
                        onClick={() => {
                          setPendingModel(model.name);
                          setSwitchError(null);
                          setSwitchMessage(null);
                        }}
                      >
                        切换
                      </Button>
                    )}
                  </div>

                  {pendingModel === model.name && (
                    <div className="mt-3 border-t border-line pt-3 text-xs">
                      <p className="text-dim">切换模型会重新加载权重，可能需要几分钟，并占用显存。</p>
                      <div className="mt-2 flex gap-2">
                        <Button
                          variant="primary"
                          className="px-2 py-1 text-xs"
                          disabled={switchingModel !== null}
                          onClick={() => void handleConfirmSwitch()}
                        >
                          {switchingModel === model.name ? '正在加载…' : '确认切换'}
                        </Button>
                        <Button
                          variant="ghost"
                          className="px-2 py-1 text-xs"
                          disabled={switchingModel !== null}
                          onClick={() => setPendingModel(null)}
                        >
                          取消
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {models !== null && models.lmModels.length > 0 && (
            <div>
              <p className="text-xs text-dim">语言模型</p>
              <ul className="mt-1 grid gap-1">
                {models.lmModels.map((lmModel) => (
                  <li key={lmModel.name} className="flex items-center gap-2 font-mono text-xs text-silk">
                    <StatusDot tone={lmModel.isLoaded ? 'ok' : 'idle'} />
                    {lmModel.name}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {switchMessage !== null && (
            <p role="status" className="text-sm text-signal">
              {switchMessage}
            </p>
          )}
          {switchError !== null && (
            <p role="alert" className="text-sm text-rec">
              {switchError}
            </p>
          )}
        </section>

        <section className="mt-6 grid gap-3">
          <SectionLabel>推理后端</SectionLabel>
          <div className="rounded-sm border border-line bg-ink px-3 py-2.5">
            <p className="flex items-center gap-2 text-xs text-silk">
              <StatusDot tone={upstream?.reachable === true ? 'ok' : 'error'} />
              当前：{BACKEND_LABELS[currentBackend]}
            </p>
            <p className="mt-1.5 text-[11px] leading-4 text-dim">
              切换会先停掉当前推理进程再加载另一个，显存只会被一个后端占用，通常需要 10–60 秒。
              生成中的任务不会被中断，请等任务结束再切。
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                className="px-2.5 py-1 text-xs"
                loading={switchingBackend !== null}
                disabled={switchingBackend !== null}
                onClick={() => void handleSwitchBackend()}
              >
                {switchingBackend !== null
                  ? '切换中…'
                  : `切换到 ${BACKEND_LABELS[otherBackend].split('（')[0]}`}
              </Button>
            </div>
            {switchMessage !== null && (
              <p role="status" className="mt-2 text-[11px] text-signal">
                {switchMessage}
              </p>
            )}
            {switchError !== null && (
              <p role="alert" className="mt-2 text-[11px] text-rec">
                {switchError}
              </p>
            )}
          </div>
        </section>

        <LoraSection backendKind={upstream?.backend ?? 'python'} />
      </aside>
    </Overlay>
  );
}
