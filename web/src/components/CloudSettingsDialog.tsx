import { useEffect, useRef, useState } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { CloudSettingsView } from '../api/types';
import { Button, TextInput } from './ui/controls';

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
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // onClose 每次渲染都是新函数，用 ref 兜住，避免 effect 反复重置表单
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [temperature, setTemperature] = useState('0.8');
  const [timeoutMs, setTimeoutMs] = useState('60000');
  const [view, setView] = useState<CloudSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isTesting, setIsTesting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);

    void api
      .cloudSettings()
      .then((loaded) => {
        setView(loaded);
        setBaseUrl(loaded.baseUrl);
        setModel(loaded.model);
        setTemperature(String(loaded.temperature));
        setTimeoutMs(String(loaded.timeoutMs));
        setApiKey('');
        setError(null);
      })
      .catch((caught: unknown) => setError(toErrorMessage(caught)));

    return () => window.removeEventListener('keydown', handleKeyDown);
    // 只在打开时加载一次：onClose 用 ref 持有，避免父组件重渲染导致表单被重置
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
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/80 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cloud-settings-title"
        onClick={(event) => event.stopPropagation()}
        className="max-h-[90dvh] w-full max-w-xl overflow-y-auto border border-line bg-panel p-5 shadow-xl"
      >
        <div className="flex items-center justify-between gap-4">
          <h2 id="cloud-settings-title" className="text-base font-semibold">
            云端模型设置
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="rounded-sm px-2 py-1 text-xs text-dim hover:text-silk"
          >
            关闭
          </button>
        </div>

        <p className="mt-2 text-xs leading-5 text-dim">
          配置一个 OpenAI 兼容的模型，用来「扩展歌词」和「润色」。没有配置时这两项会退回本地语言模型或规则整理。
          密钥只保存在本机，不会上传或返回到界面。
        </p>

        <div className="mt-4 grid gap-3">
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  setBaseUrl(preset.baseUrl);
                  setModel(preset.model);
                }}
                className="rounded-sm border border-line bg-ink px-2 py-1 text-[11px] text-dim hover:border-silk/40 hover:text-silk"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <TextInput
            label="接口地址"
            value={baseUrl}
            placeholder="https://api.openai.com/v1"
            onChange={(event) => setBaseUrl(event.target.value)}
            hint="OpenAI 兼容接口的基础地址，需要带 /v1。"
          />
          <TextInput
            label="API Key"
            type="password"
            value={apiKey}
            placeholder={view?.configured ? `已保存（${view.maskedKey}），留空表示不修改` : 'sk-...'}
            onChange={(event) => setApiKey(event.target.value)}
            hint="只保存在本机 data 目录的配置文件里。"
          />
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
          <p className="mt-3 text-[11px] leading-4 text-dim">
            当前状态：{view.configured ? `已配置密钥 ${view.maskedKey}` : '未配置密钥'}｜来源：
            {view.source === 'ui' ? '界面保存' : '环境变量'}｜配置文件：{view.filePath}
          </p>
        )}

        {error !== null && (
          <p role="alert" className="mt-3 text-sm text-rec">
            {error}
          </p>
        )}
        {message !== null && (
          <p role="status" className="mt-3 text-sm text-signal">
            {message}
          </p>
        )}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-xs text-dim">写词与润色用这个模型</span>
          <Button variant="ghost" onClick={() => void handleClear()} disabled={isBusy || view?.source !== 'ui'}>
            清除界面配置
          </Button>
          <Button variant="secondary" onClick={() => void handleTest()} disabled={isTesting || isBusy}>
            {isTesting ? '测试中…' : '测试连接'}
          </Button>
          <Button variant="primary" onClick={() => void handleSave()} disabled={isBusy}>
            {isBusy ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </div>
  );
}
