import type { InferenceBackendKind, ModelInfo } from '../api/types';
import { TRACK_CLASSES, type TaskFiles, type TaskFormState } from '../lib/taskForm';
import { AdvancedFields } from './AdvancedFields';
import { AnalysisBox } from './AnalysisBox';
import { AudioFileField } from './AudioFileField';
import { SectionLabel, SelectInput, TextArea, TextInput, Toggle } from './ui/controls';

const TASK_TYPE_OPTIONS = [
  { value: 'cover', label: '翻唱 / 风格迁移' },
  { value: 'repaint', label: '局部重绘' },
  { value: 'extract', label: '音轨分离（Base 模型）' },
  { value: 'lego', label: '叠加音轨（Base 模型）' },
  { value: 'complete', label: '编曲补全（Base 模型）' },
];

const TASK_TYPE_HINTS: Record<string, string> = {
  cover: '保留原曲的旋律结构，按新的风格描述重新生成。',
  repaint: '只重新生成指定时间段，其余部分保持不变。',
  extract: '从混音中分离出一条指定音轨。',
  lego: '在现有音频上叠加一条新的音轨。',
  complete: '按所选音轨自动补全编曲。',
};

const PROMPT_LABELS: Record<string, string> = {
  cover: '目标风格描述',
  repaint: '重绘段落的内容描述',
  lego: '新音轨的特征描述',
  complete: '整体风格描述',
};

const TRACK_LABELS: Record<string, string> = {
  vocals: '人声',
  backing_vocals: '和声',
  drums: '鼓',
  bass: '贝斯',
  guitar: '吉他',
  keyboard: '键盘',
  percussion: '打击乐',
  strings: '弦乐',
  synth: '合成器',
  fx: '音效',
  brass: '铜管',
  woodwinds: '木管',
};

const TRACK_OPTIONS = TRACK_CLASSES.map((track) => ({
  value: track,
  label: `${TRACK_LABELS[track] ?? track}（${track}）`,
}));

interface EditFieldsProps {
  form: TaskFormState;
  setField: <K extends keyof TaskFormState>(key: K, value: TaskFormState[K]) => void;
  files: TaskFiles;
  onFilesChange: (files: TaskFiles) => void;
  models: ModelInfo[];
  backendKind: InferenceBackendKind;
}

/** 音频编辑：翻唱、局部重绘、音轨分离、叠加音轨、编曲补全 */
export function EditFields({ form, setField, files, onFilesChange, models, backendKind }: EditFieldsProps) {
  const taskType = form.taskType;
  const needsPrompt = taskType !== 'extract';
  const supportsLyrics = taskType === 'cover' || taskType === 'repaint';
  const usesSingleTrack = taskType === 'extract' || taskType === 'lego';

  const toggleTrack = (track: string, checked: boolean): void => {
    const next = checked
      ? [...form.trackClasses, track]
      : form.trackClasses.filter((item) => item !== track);
    setField('trackClasses', next);
  };

  return (
    <div className="grid gap-4">
      <SelectInput
        label="处理方式"
        value={taskType}
        options={TASK_TYPE_OPTIONS}
        hint={TASK_TYPE_HINTS[taskType]}
        onChange={(event) => setField('taskType', event.target.value)}
      />

      <div className="grid gap-3">
        <SectionLabel>音频</SectionLabel>
        <AudioFileField
          label="源音频"
          required
          file={files.sourceAudio}
          onChange={(file) => onFilesChange({ ...files, sourceAudio: file })}
          hint="要处理的原始音频。文件会通过网关转交给推理服务，不会保存在平台。"
        />
        <AudioFileField
          label="参考音频"
          file={files.referenceAudio}
          onChange={(file) => onFilesChange({ ...files, referenceAudio: file })}
          hint="可选。用于引导音色和风格。"
        />
        <AnalysisBox file={files.sourceAudio} backendKind={backendKind} />
      </div>

      {taskType === 'cover' && (
        <TextInput
          label="翻唱强度"
          type="number"
          min={0}
          max={1}
          step={0.05}
          value={form.audioCoverStrength}
          onChange={(event) => setField('audioCoverStrength', event.target.value)}
          hint="0–1。越高越接近原曲结构，0.2 左右偏向风格迁移。"
        />
      )}

      {taskType === 'repaint' && (
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput
              label="开始时间（秒）"
              type="number"
              min={0}
              step={0.1}
              value={form.repaintingStart}
              onChange={(event) => setField('repaintingStart', event.target.value)}
            />
            <TextInput
              label="结束时间（秒）"
              type="number"
              min={-1}
              step={0.1}
              placeholder="-1 表示到结尾"
              value={form.repaintingEnd}
              onChange={(event) => setField('repaintingEnd', event.target.value)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectInput
              label="遮罩方式"
              value={form.chunkMaskMode}
              options={[
                { value: 'auto', label: '自动' },
                { value: 'explicit', label: '按时间范围精确遮罩' },
              ]}
              onChange={(event) => setField('chunkMaskMode', event.target.value)}
            />
            <SelectInput
              label="保留程度"
              value={form.repaintMode}
              options={[
                { value: '', label: '默认（均衡）' },
                { value: 'conservative', label: '保守：尽量保留原音频' },
                { value: 'balanced', label: '均衡' },
                { value: 'aggressive', label: '激进：完全重新扩散' },
              ]}
              onChange={(event) => setField('repaintMode', event.target.value)}
            />
          </div>
          {form.repaintMode === 'balanced' && (
            <TextInput
              label="重绘强度"
              type="number"
              min={0}
              max={1}
              step={0.05}
              placeholder="0.5"
              value={form.repaintStrength}
              onChange={(event) => setField('repaintStrength', event.target.value)}
              hint="仅均衡模式生效：0 偏向保留原音频，1 偏向完全重绘。"
            />
          )}
        </div>
      )}

      {usesSingleTrack && (
        <SelectInput
          label={taskType === 'extract' ? '要分离的音轨' : '要叠加的音轨'}
          value={form.trackName}
          options={TRACK_OPTIONS}
          onChange={(event) => setField('trackName', event.target.value)}
        />
      )}

      {taskType === 'complete' && (
        <fieldset>
          <legend className="text-xs font-medium text-dim">
            要补全的音轨（可多选）
            {form.trackClasses.length > 0 && (
              <span className="ml-2 font-mono text-[11px] text-amber">已选 {form.trackClasses.length}</span>
            )}
          </legend>
          <div className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {TRACK_CLASSES.map((track) => {
              const checked = form.trackClasses.includes(track);
              return (
                <label
                  key={track}
                  className={`flex cursor-pointer items-center gap-2 rounded-sm border px-2 py-1.5 text-sm transition-colors ${
                    checked ? 'border-amber/50 bg-amber/10 text-silk' : 'border-line bg-ink text-dim hover:border-silk/25 hover:text-silk'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="size-3.5 accent-amber"
                    checked={checked}
                    onChange={(event) => toggleTrack(track, event.target.checked)}
                  />
                  {TRACK_LABELS[track] ?? track}
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {needsPrompt && (
        <TextArea
          label={PROMPT_LABELS[taskType] ?? '音乐描述'}
          rows={3}
          placeholder="描述风格、乐器、情绪"
          value={form.prompt}
          onChange={(event) => setField('prompt', event.target.value)}
        />
      )}

      {supportsLyrics && (
        <TextArea
          label="歌词（可选）"
          rows={4}
          placeholder={'[Verse 1]\n在这里填写歌词'}
          value={form.lyrics}
          onChange={(event) => setField('lyrics', event.target.value)}
        />
      )}

      {(taskType === 'lego' || taskType === 'complete') && (
        <Toggle
          label="启用语言模型规划（thinking）"
          checked={form.thinking}
          onChange={(checked) => setField('thinking', checked)}
        />
      )}

      <TextInput
        label="处理指令（可选）"
        placeholder="留空则按任务类型自动生成"
        value={form.instruction}
        onChange={(event) => setField('instruction', event.target.value)}
      />

      <AdvancedFields form={form} setField={setField} models={models} />
    </div>
  );
}
