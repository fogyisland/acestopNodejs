import { Eye, EyeOff, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { CloudSettingsView } from '../api/types';
import { Button, Overlay, TextInput } from './ui/controls';

interface CloudSettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** 保存成功后回调，界面可以刷新状态显示 */
  onSaved: (view: CloudSettingsView) => void;
}

const PRESETS: Array<{ label: string; baseUrl: string; model: string }> = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { label: '本地 vLLM', baseUrl: 'http://127.0.0.1:8000/v1', model: 'local-model' },
];

/**
 * 云端模型设置：填写接口地址、API Key 与模型名，用于写词和润色。
 * 密钥只保存在本机 data 目录的配置文件里，不会回传到界面。
 */
export function CloudSettingsDialog({ isOpen, onClose, onSaved }: CloudSettingsDialogProps) {
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState('');
  const [temperature, setTemperature] = useState('0.8');
  const [timeoutMs, setTimeoutMs] = useState('60000');
  const [view, setView] = useState<CloudSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!isOpen) return;
    const requestId = ++requestIdRef.current;
    setError(null);
    setMessage(null);
    setShowKey(false);

    void api
      .cloudSettings()
      .then((loaded) => {
        if (requestIdRef.current !== requestId) return;
        setView(loaded);
        setBaseUrl(loaded.baseUrl);
        setModel(loaded.model);
        setTemperature(String(loaded.temperature));
        setTimeoutMs(String(loaded.timeoutMs));
        setApiKey('');
      })
      .catch((caught: unknown) => {
        if (requestIdRef.current === requestId) setError(toErrorMessage(caught));
      });
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSave = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await api.saveCloudSettings({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim().length === 0 ? undefined : apiKey.trim(),
        model: model.trim(),
        temperature: Number(temperature),
        timeoutMs: Number(timeoutMs),
      });
      setView(saved);
      setApiKey('');
      setMessage(`已保存：${saved.model}（${saved.baseUrl}）`);
      onSaved(saved);
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsBusy(false);
    }
  };

  const handleTest = async (): Promise<void> => {
    setIsTesting(true);
    setError(null);
    setMessage(null);
    try {
      // 用当前填写的值去测，不用先保存
      const result = await api.testCloudConnection({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim().length === 0 ? undefined : apiKey.trim(),
        model: model.trim(),
        temperature: Number(temperature),
        timeoutMs: Number(timeoutMs),
      });
      setMessage(`连通正常：${result.model}，${result.latencyMs} ms，模型回复「${result.reply}」`);
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsTesting(false);
    }
  };

  const handleClear = async (): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setMessage(null);
    try {
      const cleared = await api.clearCloudSettings();
      setView(cleared);
      setBaseUrl(cleared.baseUrl);
      setModel(cleared.model);
      setTemperature(String(cleared.temperature));
      setTimeoutMs(String(cleared.timeoutMs));
      setApiKey('');
      setMessage('已清除界面配置，回到环境变量里的设置');
      onSaved(cleared);
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <Overlay onClose={onClose} labelledBy="cloud-settings-title" variant="dialog" className="max-w-xl">
      <div>
        <div className="flex items-center justify-between gap-4">
          <h2 id="cloud-settings-title" className="text-base font-semibold">
            云端模型设置
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="rounded-sm p-1.5 text-dim transition-colors hover:bg-panel-2 hover:text-silk"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>

        <p className="mt-2 text-xs leading-5 text-dim">
          配置一个 OpenAI 兼容的模型，用来「扩展歌词」和「润色」。没有配置时这两项会退回本地语言模型或规则整理。
          密钥只保存在本机，不会上传或返回到界面。
        </p>

        <div className="mt-4 grid gap-3">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((preset) => {
              const active = baseUrl === preset.baseUrl;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setBaseUrl(preset.baseUrl);
                    setModel(preset.model);
                  }}
                  className={`rounded-sm border px-2.5 py-1 text-[11px] transition-colors ${
                    active
                      ? 'border-amber/60 bg-amber/10 text-amber'
                      : 'border-line bg-ink text-dim hover:border-silk/40 hover:text-silk'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <TextInput
            label="接口地址"
            value={baseUrl}
            placeholder="https://api.openai.com/v1"
            onChange={(event) => setBaseUrl(event.target.value)}
            hint="OpenAI 兼容接口的基础地址，需要带 /v1。"
          />
          <div className="relative">
            <TextInput
              label="API Key"
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              placeholder={view?.configured ? `已保存（${view.maskedKey}），留空表示不修改` : 'sk-...'}
              onChange={(event) => setApiKey(event.target.value)}
              hint="只保存在本机 data 目录的配置文件里。"
              className="pr-10"
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => setShowKey((previous) => !previous)}
              aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              className="absolute top-7 right-2 rounded-sm p-1 text-dim transition-colors hover:text-silk"
            >
              {showKey ? <EyeOff aria-hidden="true" className="size-4" /> : <Eye aria-hidden="true" className="size-4" />}
            </button>
          </div>
          <TextInput
            label="模型名"
            value={model}
            placeholder="gpt-4o-mini"
            onChange={(event) => setModel(event.target.value)}
          />
          <div className="grid grid-cols-2 gap-3">
            <TextInput
              label="温度"
              type="number"
              step="0.1"
              min={0}
              max={2}
              value={temperature}
              onChange={(event) => setTemperature(event.target.value)}
            />
            <TextInput
              label="超时（毫秒）"
              type="number"
              step={1000}
              min={1000}
              max={600000}
              value={timeoutMs}
              onChange={(event) => setTimeoutMs(event.target.value)}
            />
          </div>
        </div>

        {view !== null && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-line bg-ink px-3 py-2 text-[11px] leading-4 text-dim">
            <span className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${view.configured ? 'bg-signal' : 'bg-dim'}`}
              />
              {view.configured ? `已配置密钥 ${view.maskedKey}` : '未配置密钥'}
            </span>
            <span>来源：{view.source === 'ui' ? '界面保存' : '环境变量'}</span>
            <span className="min-w-0 truncate font-mono" title={view.filePath}>
              {view.filePath}
            </span>
          </div>
        )}

        {error !== null && (
          <p role="alert" className="mt-3 rounded-sm border border-rec/40 bg-rec/10 px-3 py-2 text-sm text-rec">
            {error}
          </p>
        )}
        {message !== null && (
          <p role="status" className="mt-3 rounded-sm border border-signal/30 bg-signal/10 px-3 py-2 text-sm text-signal">
            {message}
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto hidden text-xs text-dim sm:inline">写词与润色用这个模型</span>
          <Button variant="ghost" onClick={() => void handleClear()} disabled={isBusy || view?.source !== 'ui'}>
            清除界面配置
          </Button>
          <Button variant="secondary" onClick={() => void handleTest()} loading={isTesting} disabled={isBusy}>
            {isTesting ? '测试中…' : '测试连接'}
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} loading={isBusy} disabled={isTesting}>
            {isBusy ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </Overlay>
  );
}
