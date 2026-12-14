import { ChevronDown } from 'lucide-react';
import {
  useId,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from '../../lib/cx';

export const inputClassName =
  'w-full rounded-sm border border-line bg-ink px-2.5 py-2 text-sm text-silk placeholder:text-dim/60 focus:border-amber disabled:opacity-50';

export type StatusTone = 'ok' | 'busy' | 'error' | 'idle';

const TONE_CLASSES: Record<StatusTone, string> = {
  ok: 'bg-signal',
  busy: 'bg-amber',
  error: 'bg-rec',
  idle: 'bg-dim',
};

/** 状态指示灯：颜色只表达状态，含义始终由旁边的文字承担 */
export function StatusDot({ tone, className }: { tone: StatusTone; className?: string }) {
  return <span aria-hidden="true" className={cx('inline-block size-2 shrink-0 rounded-full', TONE_CLASSES[tone], className)} />;
}

interface LabeledControlProps {
  label: string;
  hint?: string;
  controlId: string;
  children: ReactNode;
}

function LabeledControl({ label, hint, controlId, children }: LabeledControlProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={controlId} className="text-xs text-dim">
        {label}
      </label>
      {children}
      {hint !== undefined && (
        <p id={`${controlId}-hint`} className="text-[11px] leading-4 text-dim/80">
          {hint}
        </p>
      )}
    </div>
  );
}

interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
}

export function TextInput({ label, hint, id, className, ...props }: TextInputProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  return (
    <LabeledControl label={label} hint={hint} controlId={controlId}>
      <input
        id={controlId}
        aria-describedby={hint === undefined ? undefined : `${controlId}-hint`}
        className={cx(inputClassName, className)}
        {...props}
      />
    </LabeledControl>
  );
}

interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  hint?: string;
}

export function TextArea({ label, hint, id, className, ...props }: TextAreaProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  return (
    <LabeledControl label={label} hint={hint} controlId={controlId}>
      <textarea
        id={controlId}
        aria-describedby={hint === undefined ? undefined : `${controlId}-hint`}
        className={cx(inputClassName, 'min-h-24 resize-y leading-6', className)}
        {...props}
      />
    </LabeledControl>
  );
}

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectInputProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  hint?: string;
  options: SelectOption[];
}

export function SelectInput({ label, hint, options, id, className, ...props }: SelectInputProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  return (
    <LabeledControl label={label} hint={hint} controlId={controlId}>
      <select
        id={controlId}
        aria-describedby={hint === undefined ? undefined : `${controlId}-hint`}
        className={cx(inputClassName, className)}
        {...props}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </LabeledControl>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'border-amber bg-amber text-ink hover:bg-amber/90',
  secondary: 'border-line bg-panel-2 text-silk hover:border-silk/40',
  ghost: 'border-transparent text-dim hover:text-silk',
  danger: 'border-transparent text-rec hover:bg-rec/10',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
}

export function Button({ variant = 'secondary', className, type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-sm border px-3 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        BUTTON_VARIANTS[variant],
        className,
      )}
      {...props}
    />
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}

export function Segmented<T extends string>({ label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-sm border border-line bg-ink p-0.5">
      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={isSelected}
            onClick={() => onChange(option.value)}
            className={cx(
              'rounded-sm px-3 py-1.5 text-sm',
              isSelected ? 'bg-amber text-ink font-medium' : 'text-dim hover:text-silk',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

interface ToggleProps {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

export function Toggle({ label, description, checked, onChange, disabled }: ToggleProps) {
  const controlId = useId();
  return (
    <div className="flex items-start gap-2.5">
      <input
        id={controlId}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-1 size-4 shrink-0 accent-amber disabled:opacity-50"
      />
      <label htmlFor={controlId} className={cx('text-sm text-silk', disabled === true && 'opacity-50')}>
        {label}
        {description !== undefined && <span className="mt-0.5 block text-xs leading-5 text-dim">{description}</span>}
      </label>
    </div>
  );
}

/** 分区标题：琥珀色小方块相当于面板上的指示灯 */
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex items-center gap-2 text-xs font-medium text-dim">
      <span aria-hidden="true" className="size-1.5 bg-amber" />
      {children}
    </h3>
  );
}

interface CollapsibleProps {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}

export function Collapsible({ title, defaultOpen = false, children }: CollapsibleProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const panelId = useId();
  return (
    <div className="border-t border-line pt-3">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={() => setIsOpen((previous) => !previous)}
        className="flex w-full items-center justify-between gap-2 text-left text-xs font-medium text-dim hover:text-silk"
      >
        <span>{title}</span>
        <ChevronDown aria-hidden="true" className={cx('size-4 transition-transform', isOpen && 'rotate-180')} />
      </button>
      {isOpen && (
        <div id={panelId} className="mt-3 grid gap-3">
          {children}
        </div>
      )}
    </div>
  );
}
