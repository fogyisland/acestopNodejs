import { ChevronDown, Loader2 } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../../lib/cx';

export const inputClassName =
  'w-full rounded-sm border border-line bg-ink px-2.5 py-2 text-sm text-silk placeholder:text-dim/50 transition-colors hover:border-silk/25 focus:border-amber focus:outline-none focus:ring-2 focus:ring-amber/20 disabled:cursor-not-allowed disabled:opacity-50';

export type StatusTone = 'ok' | 'busy' | 'error' | 'idle';

const TONE_CLASSES: Record<StatusTone, string> = {
  ok: 'bg-signal shadow-[0_0_6px_rgba(88,211,155,0.55)]',
  busy: 'bg-amber shadow-[0_0_6px_rgba(255,178,36,0.55)]',
  error: 'bg-rec shadow-[0_0_6px_rgba(255,91,71,0.55)]',
  idle: 'bg-dim',
};

/** 状态指示灯：颜色只表达状态，含义始终由旁边的文字承担 */
export function StatusDot({ tone, className }: { tone: StatusTone; className?: string }) {
  return <span aria-hidden="true" className={cx('inline-block size-2 shrink-0 rounded-full', TONE_CLASSES[tone], className)} />;
}

/** 行内加载图标：保持按钮宽度稳定，避免文字跳动 */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 aria-hidden="true" className={cx('size-3.5 shrink-0 animate-spin', className)} />;
}

interface LabeledControlProps {
  label: string;
  hint?: string;
  controlId: string;
  children: ReactNode;
  className?: string;
}

function LabeledControl({ label, hint, controlId, children, className }: LabeledControlProps) {
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      {label.length > 0 && (
        <label htmlFor={controlId} className="text-xs font-medium text-dim">
          {label}
        </label>
      )}
      {children}
      {hint !== undefined && hint.length > 0 && (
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
        aria-describedby={hint === undefined || hint.length === 0 ? undefined : `${controlId}-hint`}
        className={cx(inputClassName, className)}
        {...props}
      />
    </LabeledControl>
  );
}

interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: string;
}

export function TextArea({ label = '', hint, id, className, ...props }: TextAreaProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  return (
    <LabeledControl label={label} hint={hint} controlId={controlId}>
      <textarea
        id={controlId}
        aria-describedby={hint === undefined || hint.length === 0 ? undefined : `${controlId}-hint`}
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
        aria-describedby={hint === undefined || hint.length === 0 ? undefined : `${controlId}-hint`}
        className={cx(inputClassName, 'pr-8', className)}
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
  primary:
    'border-amber bg-amber text-ink hover:bg-amber/90 active:bg-amber/80 shadow-[0_0_0_1px_rgba(255,178,36,0.25),0_0_18px_rgba(255,178,36,0.14)] hover:shadow-[0_0_0_1px_rgba(255,178,36,0.4),0_0_24px_rgba(255,178,36,0.25)]',
  secondary: 'border-line bg-panel-2 text-silk hover:border-silk/40 hover:bg-panel',
  ghost: 'border-transparent text-dim hover:bg-panel-2/70 hover:text-silk',
  danger: 'border-transparent text-rec hover:bg-rec/10',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  /** 加载中：自动禁用并显示行内加载图标 */
  loading?: boolean;
}

export function Button({ variant = 'secondary', className, type = 'button', loading = false, disabled, children, ...props }: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled === true || loading}
      className={cx(
        'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-sm border px-3 py-2 text-sm font-medium transition-all duration-150 select-none active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100',
        BUTTON_VARIANTS[variant],
        className,
      )}
      {...props}
    >
      {loading && <Spinner />}
      {children}
    </button>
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
              'min-h-8 rounded-sm px-3 py-1.5 text-sm transition-colors',
              isSelected ? 'bg-amber font-medium text-ink shadow-sm' : 'text-dim hover:text-silk',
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
    <div
      className={cx(
        'flex items-start gap-3 rounded-sm border border-line/70 bg-ink/50 px-3 py-2 transition-colors',
        disabled === true ? 'opacity-50' : 'hover:border-line hover:bg-panel-2/40',
      )}
    >
      <button
        id={controlId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${controlId}-label`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          'relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors',
          checked ? 'border-amber/70 bg-amber/90' : 'border-line bg-panel-2',
          disabled === true ? 'cursor-not-allowed' : 'cursor-pointer',
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            'inline-block size-3.5 rounded-full bg-silk shadow transition-transform duration-150',
            checked ? 'translate-x-[18px] bg-ink' : 'translate-x-[2px] bg-dim',
          )}
        />
      </button>
      {/* 点击整段文字也能切换开关（button 不是 labelable 元素，label htmlFor 不会触发 click） */}
      <label
        id={`${controlId}-label`}
        htmlFor={controlId}
        onClick={(event) => {
          event.preventDefault();
          if (disabled !== true) onChange(!checked);
        }}
        className={cx('select-none text-sm text-silk', disabled !== true && 'cursor-pointer')}
      >
        {label}
        {description !== undefined && description.length > 0 && (
          <span className="mt-0.5 block text-xs leading-5 text-dim">{description}</span>
        )}
      </label>
    </div>
  );
}

/** 全局唯一的弹窗/抽屉挂载节点：让面板覆盖在 sticky 顶栏之上 */
function getOverlayRoot(): HTMLElement {
  const existing = document.getElementById('overlay-root');
  if (existing !== null) return existing;
  const created = document.createElement('div');
  created.id = 'overlay-root';
  document.body.appendChild(created);
  return created;
}

interface OverlayProps {
  onClose: () => void;
  labelledBy: string;
  children: ReactNode;
  /** 抽屉（右侧滑入）或居中对话框 */
  variant?: 'drawer' | 'dialog';
  className?: string;
}

/** 统一的模态容器：遮罩、Esc 关闭、焦点循环、关闭后焦点归还、滚动锁定 */
export function Overlay({ onClose, labelledBy, children, variant = 'dialog', className }: OverlayProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const panel = panelRef.current;
    if (panel !== null) {
      // 焦点落到容器内第一个可聚焦控件（没有时落到面板本身）
      const initial = panel.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href]',
      );
      (initial ?? panel).focus();
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || panel === null) return;
      const focusable = panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, []);

  const container = (
    <div
      className={cx(
        'fixed inset-0 z-50 flex bg-ink/75 backdrop-blur-sm',
        variant === 'drawer' ? 'justify-end' : 'items-center justify-center p-4',
      )}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className={cx(
          'border-line bg-panel shadow-2xl outline-none',
          variant === 'drawer'
            ? 'h-full w-full max-w-lg animate-slide-in-right overflow-y-auto border-l p-5'
            : 'max-h-[90dvh] w-full animate-fade-in overflow-y-auto border',
          className,
        )}
      >
        {children}
      </div>
    </div>
  );

  return createPortal(container, getOverlayRoot());
}

/** 分区标题：琥珀色小方块相当于面板上的指示灯 */
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h3 className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-dim uppercase">
      <span aria-hidden="true" className="size-1.5 rounded-[1px] bg-amber" />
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
        className="flex min-h-8 w-full items-center justify-between gap-2 rounded-sm px-1 py-1 text-left text-xs font-medium text-dim transition-colors hover:bg-panel-2/50 hover:text-silk"
      >
        <span>{title}</span>
        <ChevronDown
          aria-hidden="true"
          className={cx('size-4 shrink-0 transition-transform duration-200', isOpen && 'rotate-180 text-amber')}
        />
      </button>
      {isOpen && (
        <div id={panelId} className="mt-3 grid gap-3 animate-fade-in">
          {children}
        </div>
      )}
    </div>
  );
}
