import { memo } from 'react';
import type { ModelInfo } from '../api/types';
import type { TaskFormState } from '../lib/taskForm';
import { Collapsible, SelectInput, TextInput, Toggle } from './ui/controls';

interface AdvancedFieldsProps {
  form: TaskFormState;
  setField: <K extends keyof TaskFormState>(key: K, value: TaskFormState[K]) => void;
  models: ModelInfo[];
}

/** 高级面板实际读取的字段：其余字段变化（如描述、歌词输入）不触发本组件重渲染 */
const ADVANCED_KEYS: ReadonlyArray<keyof TaskFormState> = [
  'model', 'inferenceSteps', 'guidanceScale', 'shift', 'inferMethod', 'useRandomSeed', 'seed',
  'timesteps', 'useAdg', 'cfgIntervalStart', 'cfgIntervalEnd', 'lmModelPath', 'lmBackend',
  'lmTemperature', 'lmCfgScale', 'lmTopK', 'lmTopP', 'lmRepetitionPenalty', 'useCotCaption',
  'useCotLanguage', 'constrainedDecoding', 'allowLmBatch',
];

function sameAdvancedForm(left: TaskFormState, right: TaskFormState): boolean {
  for (const key of ADVANCED_KEYS) {
    if (left[key] !== right[key]) return false;
  }
  return true;
}

/** 高级参数：模型与采样、DiT 高级项、5Hz 语言模型。默认折叠，避免干扰常规使用 */
function AdvancedFieldsInner({ form, setField, models }: AdvancedFieldsProps) {
  const modelOptions = [
    { value: '', label: '默认模型' },
    ...models.map((model) => ({
      value: model.name,
      label: `${model.name}${model.isLoaded ? '（已加载）' : ''}`,
    })),
  ];

  return (
    <div className="grid gap-3">
      <Collapsible title="模型与采样">
        <SelectInput
          label="DiT 模型"
          value={form.model}
          options={modelOptions}
          onChange={(event) => setField('model', event.target.value)}
          hint="推理服务加载了多个模型时可以选择；留空使用默认模型。"
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextInput
            label="推理步数"
            type="number"
            min={1}
            max={200}
            step={1}
            placeholder="8（Turbo 推荐）"
            value={form.inferenceSteps}
            onChange={(event) => setField('inferenceSteps', event.target.value)}
          />
          <TextInput
            label="引导系数"
            type="number"
            min={0}
            max={30}
            step={0.1}
            placeholder="7.0（仅 Base 生效）"
            value={form.guidanceScale}
            onChange={(event) => setField('guidanceScale', event.target.value)}
          />
          <TextInput
            label="时间步偏移"
            type="number"
            min={1}
            max={5}
            step={0.1}
            placeholder="3.0"
            value={form.shift}
            onChange={(event) => setField('shift', event.target.value)}
          />
          <SelectInput
            label="扩散方法"
            value={form.inferMethod}
            options={[
              { value: '', label: '默认（ode）' },
              { value: 'ode', label: 'ode（更快）' },
              { value: 'sde', label: 'sde（随机）' },
            ]}
            onChange={(event) => setField('inferMethod', event.target.value)}
          />
        </div>
        <Toggle
          label="随机种子"
          description="关闭后每次使用相同的种子，结果可复现。"
          checked={form.useRandomSeed}
          onChange={(checked) => setField('useRandomSeed', checked)}
        />
        <TextInput
          label="种子"
          type="number"
          min={-1}
          max={2147483647}
          step={1}
          placeholder="例如 12345"
          value={form.seed}
          disabled={form.useRandomSeed}
          onChange={(event) => setField('seed', event.target.value)}
        />
        <TextInput
          label="自定义时间步"
          placeholder="0.97,0.76,0.615,0.5,0.395,0.28,0.18,0.085,0"
          value={form.timesteps}
          onChange={(event) => setField('timesteps', event.target.value)}
          hint="填写后覆盖推理步数和时间步偏移。"
        />
      </Collapsible>

      <Collapsible title="DiT 高级项（Base 模型）">
        <Toggle
          label="自适应双重引导（ADG）"
          description="提升 Base 模型的生成质量，Turbo 模型不需要。"
          checked={form.useAdg}
          onChange={(checked) => setField('useAdg', checked)}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextInput
            label="CFG 开始比例"
            type="number"
            min={0}
            max={1}
            step={0.05}
            placeholder="0.0"
            value={form.cfgIntervalStart}
            onChange={(event) => setField('cfgIntervalStart', event.target.value)}
          />
          <TextInput
            label="CFG 结束比例"
            type="number"
            min={0}
            max={1}
            step={0.05}
            placeholder="1.0"
            value={form.cfgIntervalEnd}
            onChange={(event) => setField('cfgIntervalEnd', event.target.value)}
          />
        </div>
      </Collapsible>

      <Collapsible title="5Hz 语言模型">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextInput
            label="语言模型"
            placeholder="acestep-5Hz-lm-0.6B"
            value={form.lmModelPath}
            onChange={(event) => setField('lmModelPath', event.target.value)}
            hint="留空使用服务默认加载的模型。"
          />
          <SelectInput
            label="推理后端"
            value={form.lmBackend}
            options={[
              { value: '', label: '默认（vllm）' },
              { value: 'vllm', label: 'vllm' },
              { value: 'pt', label: 'pt（PyTorch）' },
              { value: 'mlx', label: 'mlx（Apple 芯片）' },
            ]}
            onChange={(event) => setField('lmBackend', event.target.value)}
          />
          <TextInput
            label="采样温度"
            type="number"
            min={0}
            max={2}
            step={0.05}
            placeholder="0.85"
            value={form.lmTemperature}
            onChange={(event) => setField('lmTemperature', event.target.value)}
          />
          <TextInput
            label="CFG 系数"
            type="number"
            min={0}
            max={20}
            step={0.1}
            placeholder="2.5"
            value={form.lmCfgScale}
            onChange={(event) => setField('lmCfgScale', event.target.value)}
          />
          <TextInput
            label="Top-K"
            type="number"
            min={0}
            max={1000}
            step={1}
            placeholder="0（关闭）"
            value={form.lmTopK}
            onChange={(event) => setField('lmTopK', event.target.value)}
          />
          <TextInput
            label="Top-P"
            type="number"
            min={0}
            max={1}
            step={0.05}
            placeholder="0.9"
            value={form.lmTopP}
            onChange={(event) => setField('lmTopP', event.target.value)}
          />
          <TextInput
            label="重复惩罚"
            type="number"
            min={0}
            max={2}
            step={0.05}
            placeholder="1.0"
            value={form.lmRepetitionPenalty}
            onChange={(event) => setField('lmRepetitionPenalty', event.target.value)}
          />
        </div>
        <Toggle
          label="让模型改写描述"
          description="通过思维链增强输入的音乐描述。"
          checked={form.useCotCaption}
          onChange={(checked) => setField('useCotCaption', checked)}
        />
        <Toggle
          label="让模型判断人声语言"
          checked={form.useCotLanguage}
          onChange={(checked) => setField('useCotLanguage', checked)}
        />
        <Toggle
          label="约束解码"
          description="保证语言模型输出结构化字段，关闭后可能解析失败。"
          checked={form.constrainedDecoding}
          onChange={(checked) => setField('constrainedDecoding', checked)}
        />
        <Toggle
          label="允许批量处理"
          description="多条结果一起送入语言模型，速度更快、更占显存。"
          checked={form.allowLmBatch}
          onChange={(checked) => setField('allowLmBatch', checked)}
        />
      </Collapsible>
    </div>
  );
}

export const AdvancedFields = memo(AdvancedFieldsInner, (previous, next) =>
  previous.models === next.models &&
  previous.setField === next.setField &&
  sameAdvancedForm(previous.form, next.form),
);
