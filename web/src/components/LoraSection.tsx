import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { InferenceBackendKind, LoraStatus } from '../api/types';
import { Button, SectionLabel, StatusDot, TextInput } from './ui/controls';

interface LoraSectionProps {
  backendKind: InferenceBackendKind;
}

const EMPTY_STATUS: LoraStatus = {
  loaded: false,
  active: false,
  scale: 1,
  adapterType: null,
  activeAdapter: null,
  adapters: [],
  scales: {},
};

/** LoRA 运行时适配器：加载、启用、强度调整（仅 Python 后端提供） */
export function LoraSection({ backendKind }: LoraSectionProps) {
  const supported = backendKind === 'python';
  const [status, setStatus] = useState<LoraStatus>(EMPTY_STATUS);
  const [loraPath, setLoraPath] = useState('');
  const [adapterName, setAdapterName] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    if (!supported) return;
    try {
      setStatus(await api.loraStatus());
      setError(null);
    } catch (caught) {
      setError(toErrorMessage(caught));
    }
  }, [supported]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(
    async (action: () => Promise<LoraStatus>, successMessage: string): Promise<void> => {
      setIsBusy(true);
      setError(null);
      setMessage(null);
      try {
        setStatus(await action());
        setMessage(successMessage);
      } catch (caught) {
        setError(toErrorMessage(caught));
      } finally {
        setIsBusy(false);
      }
    },
    [],
  );

  if (!supported) {
    return (
      <section className="mt-6 grid gap-3">
        <SectionLabel>LoRA 适配器</SectionLabel>
        <p className="text-sm text-dim">
          C++ 推理后端（ace-server）没有 LoRA 接口。请把 <code className="font-mono">INFERENCE_BACKEND</code> 改成{' '}
          <code className="font-mono">python</code> 后使用本功能。
        </p>
      </section>
    );
  }

  return (
    <section className="mt-6 grid gap-3">
      <SectionLabel>LoRA 适配器</SectionLabel>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        <div>
          <dt className="text-[11px] text-dim">状态</dt>
          <dd className="flex items-center gap-2 text-xs text-silk">
            <StatusDot tone={status.loaded ? 'ok' : 'idle'} />
            {status.loaded ? '已加载' : '未加载'}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-dim">参与推理</dt>
          <dd className="flex items-center gap-2 text-xs text-silk">
            <StatusDot tone={status.active ? 'ok' : 'idle'} />
            {status.active ? '已启用' : '已停用'}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-dim">适配器</dt>
          <dd className="font-mono text-xs text-silk">{status.activeAdapter ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-dim">类型</dt>
          <dd className="font-mono text-xs text-silk">{status.adapterType ?? '—'}</dd>
        </div>
      </dl>

      <TextInput
        label="适配器路径"
        placeholder="/path/to/adapter 或 adapter.safetensors"
        value={loraPath}
        onChange={(event) => setLoraPath(event.target.value)}
        hint="推理服务所在机器上的路径。目录或 safetensors 文件都可以。"
      />

      <TextInput
        label="适配器名（可选）"
        placeholder="多适配器模式下的名字"
        value={adapterName}
        onChange={(event) => setAdapterName(event.target.value)}
      />

      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          className="px-3 py-1.5 text-xs"
          disabled={isBusy || loraPath.trim().length === 0}
          onClick={() => {
            const name = adapterName.trim();
            void run(
              () => api.loadLora(loraPath.trim(), name.length > 0 ? name : undefined),
              '适配器已加载',
            );
          }}
        >
          加载适配器
        </Button>
        <Button
          variant="secondary"
          className="px-3 py-1.5 text-xs"
          disabled={isBusy || !status.loaded}
          onClick={() => void run(() => api.unloadLora(), '适配器已卸载')}
        >
          卸载
        </Button>
        <Button
          variant="ghost"
          className="px-3 py-1.5 text-xs"
          disabled={isBusy || !status.loaded}
          onClick={() => void run(() => api.toggleLora(!status.active), status.active ? '已停用' : '已启用')}
        >
          {status.active ? '停用' : '启用'}
        </Button>
      </div>

      <div className="rounded-sm border border-line bg-ink px-3 py-2.5">
        <label className="grid gap-2 text-xs text-dim" htmlFor="lora-scale">
          <span className="flex items-center justify-between">
            <span>适配器强度</span>
            <span className="font-mono text-silk">{status.scale.toFixed(2)}</span>
          </span>
          <input
            id="lora-scale"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={status.scale}
            disabled={isBusy || !status.loaded}
            onChange={(event) => {
              const scale = Number(event.target.value);
              void run(() => api.setLoraScale(scale), `强度已设为 ${scale.toFixed(2)}`);
            }}
            style={{ '--range-progress': `${Math.round(status.scale * 100)}%` } as CSSProperties}
            className="h-4 w-full"
          />
          <span className="flex justify-between font-mono text-[10px] text-dim/70">
            <span>0.00 关闭影响</span>
            <span>1.00 完整权重</span>
          </span>
        </label>
      </div>

      {status.adapters.length > 0 && (
        <div>
          <p className="text-[11px] text-dim">已加载的适配器</p>
          <ul className="mt-1 grid gap-1">
            {status.adapters.map((adapter) => (
              <li key={adapter} className="font-mono text-xs text-silk">
                {adapter}
              </li>
            ))}
          </ul>
        </div>
      )}

      {message !== null && (
        <p role="status" className="text-xs text-signal">
          {message}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="text-xs text-rec">
          {error}
        </p>
      )}
    </section>
  );
}
