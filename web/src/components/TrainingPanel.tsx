import { X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { InferenceBackendKind, PreprocessStatus, TrainingStatus } from '../api/types';
import { formatSeconds } from '../lib/format';
import { Button, Overlay, SectionLabel, StatusDot, TextInput } from './ui/controls';

interface TrainingPanelProps {
  isOpen: boolean;
  onClose: () => void;
  backendKind: InferenceBackendKind;
}

const STATUS_POLL_MS = 3000;

/** LoRA 训练面板：数据集 → 预处理 → 训练 → 导出（仅 Python 后端提供） */
export function TrainingPanel({ isOpen, onClose, backendKind }: TrainingPanelProps) {
  const supported = backendKind === 'python';
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [audioDir, setAudioDir] = useState('');
  const [datasetName, setDatasetName] = useState('my_lora_dataset');
  const [customTag, setCustomTag] = useState('');
  const [datasetPath, setDatasetPath] = useState('');
  const [datasetInfo, setDatasetInfo] = useState<string | null>(null);

  const [tensorDir, setTensorDir] = useState('');
  const [outputDir, setOutputDir] = useState('');
  const [preprocessStatus, setPreprocessStatus] = useState<PreprocessStatus | null>(null);

  const [loraRank, setLoraRank] = useState('64');
  const [loraAlpha, setLoraAlpha] = useState('128');
  const [trainEpochs, setTrainEpochs] = useState('10');
  const [learningRate, setLearningRate] = useState('0.0001');
  const [batchSize, setBatchSize] = useState('1');
  const [loraOutputDir, setLoraOutputDir] = useState('./lora_output');
  const [exportPath, setExportPath] = useState('');
  const [trainingStatus, setTrainingStatus] = useState<TrainingStatus | null>(null);

  const refreshStatus = useCallback(async (): Promise<void> => {
    if (!supported) return;
    try {
      setTrainingStatus(await api.trainingStatus());
      setError(null);
    } catch (caught) {
      setError(toErrorMessage(caught));
    }
  }, [supported]);

  // 面板打开时轮询训练状态（页面隐藏时跳过）
  useEffect(() => {
    if (!isOpen || !supported) return;
    void refreshStatus();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshStatus();
    }, STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [isOpen, supported, refreshStatus]);

  const run = useCallback(async (action: () => Promise<string>): Promise<void> => {
    setIsBusy(true);
    setError(null);
    setMessage(null);
    try {
      setMessage(await action());
      await refreshStatus();
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setIsBusy(false);
    }
  }, [refreshStatus]);

  if (!isOpen) return null;

  const preprocessPercent =
    preprocessStatus !== null && preprocessStatus.total > 0
      ? Math.min(100, Math.round((preprocessStatus.current / preprocessStatus.total) * 100))
      : null;

  return (
    <Overlay onClose={onClose} labelledBy="training-panel-title" variant="drawer">
      <aside>
        <div className="flex items-center justify-between gap-4">
          <h2 id="training-panel-title" className="text-base font-semibold">
            LoRA 训练
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭训练面板"
            className="rounded-sm p-1.5 text-dim transition-colors hover:bg-panel-2 hover:text-silk"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>

        {!supported && (
          <p className="mt-4 border border-line bg-ink px-3 py-2 text-sm text-dim">
            C++ 推理后端（ace-server）没有训练接口。请把 <code className="font-mono">INFERENCE_BACKEND</code> 改成{' '}
            <code className="font-mono">python</code> 后使用本功能。
          </p>
        )}

        {supported && (
          <div className="mt-5 grid gap-6">
            <section className="grid gap-3">
              <SectionLabel>1 · 数据集</SectionLabel>
              <TextInput
                label="音频目录"
                placeholder="/data/my_songs"
                value={audioDir}
                onChange={(event) => setAudioDir(event.target.value)}
                hint="推理服务所在机器上的音频目录。"
              />
              <TextInput
                label="数据集名称"
                value={datasetName}
                onChange={(event) => setDatasetName(event.target.value)}
              />
              <TextInput
                label="自定义标签（可选）"
                placeholder="my_style"
                value={customTag}
                onChange={(event) => setCustomTag(event.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  className="px-3 py-1.5 text-xs"
                  disabled={isBusy || audioDir.trim().length === 0}
                  onClick={() =>
                    void run(async () => {
                      const result = await api.scanDataset({
                        audio_dir: audioDir.trim(),
                        dataset_name: datasetName.trim(),
                        custom_tag: customTag.trim(),
                        all_instrumental: true,
                      });
                      setDatasetInfo(`${result.datasetName}：${result.numSamples} 个样本（已标注 ${result.labeledCount}）`);
                      return result.message;
                    })
                  }
                >
                  扫描目录
                </Button>
              </div>

              <TextInput
                label="或加载已有数据集 JSON"
                placeholder="/data/my_songs/my_lora_dataset.json"
                value={datasetPath}
                onChange={(event) => setDatasetPath(event.target.value)}
              />
              <Button
                variant="ghost"
                className="px-3 py-1.5 text-xs justify-self-start"
                disabled={isBusy || datasetPath.trim().length === 0}
                onClick={() =>
                  void run(async () => {
                    const result = await api.loadDataset(datasetPath.trim());
                    setDatasetInfo(`${result.datasetName}：${result.numSamples} 个样本（已标注 ${result.labeledCount}）`);
                    return result.message;
                  })
                }
              >
                加载数据集
              </Button>

              {datasetInfo !== null && <p className="text-xs text-signal">{datasetInfo}</p>}
            </section>

            <section className="grid gap-3">
              <SectionLabel>2 · 预处理</SectionLabel>
              <TextInput
                label="张量输出目录"
                placeholder="/data/tensors"
                value={outputDir}
                onChange={(event) => setOutputDir(event.target.value)}
                hint="把音频编码成训练用的张量；需要先扫描或加载数据集。"
              />
              <Button
                variant="secondary"
                className="px-3 py-1.5 text-xs justify-self-start"
                disabled={isBusy || outputDir.trim().length === 0}
                onClick={() =>
                  void run(async () => {
                    const status = await api.preprocessDataset(outputDir.trim());
                    setPreprocessStatus(status);
                    setTensorDir(outputDir.trim());
                    return status.progress || '预处理已启动';
                  })
                }
              >
                开始预处理
              </Button>
              {preprocessStatus !== null && (
                <div className="rounded-sm border border-line bg-ink px-3 py-2 text-xs">
                  <p className="flex items-center gap-2 text-silk">
                    <StatusDot tone={preprocessStatus.error !== null ? 'error' : 'busy'} />
                    {preprocessStatus.status}｜{preprocessStatus.current}/{preprocessStatus.total}
                    {preprocessStatus.error !== null && <span className="text-rec">{preprocessStatus.error}</span>}
                  </p>
                  {preprocessPercent !== null && (
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-line">
                      <div
                        className="h-full rounded-full bg-amber transition-[width] duration-500"
                        style={{ width: `${preprocessPercent}%` }}
                      />
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="grid gap-3">
              <SectionLabel>3 · 训练</SectionLabel>
              <TextInput
                label="张量目录"
                placeholder="/data/tensors"
                value={tensorDir}
                onChange={(event) => setTensorDir(event.target.value)}
              />
              <div className="grid grid-cols-2 gap-3">
                <TextInput label="LoRA rank" type="number" value={loraRank} onChange={(event) => setLoraRank(event.target.value)} />
                <TextInput label="LoRA alpha" type="number" value={loraAlpha} onChange={(event) => setLoraAlpha(event.target.value)} />
                <TextInput label="训练轮数" type="number" value={trainEpochs} onChange={(event) => setTrainEpochs(event.target.value)} />
                <TextInput label="学习率" type="number" step="0.00001" value={learningRate} onChange={(event) => setLearningRate(event.target.value)} />
                <TextInput label="批大小" type="number" value={batchSize} onChange={(event) => setBatchSize(event.target.value)} />
                <TextInput label="训练输出目录" value={loraOutputDir} onChange={(event) => setLoraOutputDir(event.target.value)} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  className="px-3 py-1.5 text-xs"
                  disabled={isBusy || tensorDir.trim().length === 0}
                  onClick={() =>
                    void run(async () => {
                      await api.startTraining({
                        tensor_dir: tensorDir.trim(),
                        lora_rank: Number(loraRank),
                        lora_alpha: Number(loraAlpha),
                        train_epochs: Number(trainEpochs),
                        learning_rate: Number(learningRate),
                        train_batch_size: Number(batchSize),
                        lora_output_dir: loraOutputDir.trim(),
                      });
                      return '训练已启动';
                    })
                  }
                >
                  开始训练
                </Button>
                <Button
                  variant="danger"
                  className="px-3 py-1.5 text-xs"
                  disabled={isBusy || trainingStatus?.isTraining !== true}
                  onClick={() => void run(async () => (await api.stopTraining()).status)}
                >
                  停止
                </Button>
              </div>

              {trainingStatus !== null && (
                <div className="border border-line bg-ink px-3 py-2 text-xs">
                  <p className="flex items-center gap-2 text-silk">
                    <StatusDot tone={trainingStatus.isTraining ? 'busy' : 'idle'} />
                    {trainingStatus.status}｜第 {trainingStatus.currentEpoch} 轮｜步 {trainingStatus.currentStep}
                    {trainingStatus.currentLoss !== null ? `｜loss ${trainingStatus.currentLoss.toFixed(4)}` : ''}
                  </p>
                  {trainingStatus.isTraining && trainingStatus.estimatedTimeRemaining > 0 && (
                    <p className="mt-1 text-dim">预计剩余 {formatSeconds(trainingStatus.estimatedTimeRemaining)}</p>
                  )}
                  {trainingStatus.error !== null && <p className="mt-1 text-rec">{trainingStatus.error}</p>}
                  {trainingStatus.trainingLog.length > 0 && (
                    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-4 text-dim">
                      {trainingStatus.trainingLog.slice(-2000)}
                    </pre>
                  )}
                </div>
              )}
            </section>

            <section className="grid gap-3">
              <SectionLabel>4 · 导出</SectionLabel>
              <TextInput
                label="导出目录"
                placeholder="/data/adapters/my_lora"
                value={exportPath}
                onChange={(event) => setExportPath(event.target.value)}
              />
              <Button
                variant="secondary"
                className="px-3 py-1.5 text-xs justify-self-start"
                disabled={isBusy || exportPath.trim().length === 0}
                onClick={() =>
                  void run(async () => {
                    const result = await api.exportTraining(exportPath.trim(), loraOutputDir.trim());
                    return `${result.message}（${result.exportPath}）`;
                  })
                }
              >
                导出适配器
              </Button>
              <p className="text-[11px] leading-4 text-dim">
                导出后可以在「服务 → LoRA 适配器」里加载这个目录。
              </p>
            </section>

            {message !== null && (
              <p role="status" className="rounded-sm border border-signal/30 bg-signal/10 px-3 py-2 text-sm text-signal">
                {message}
              </p>
            )}
            {error !== null && (
              <p role="alert" className="rounded-sm border border-rec/40 bg-rec/10 px-3 py-2 text-sm text-rec">
                {error}
              </p>
            )}
          </div>
        )}
      </aside>
    </Overlay>
  );
}
