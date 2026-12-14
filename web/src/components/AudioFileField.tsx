import { useEffect, useId, useRef } from 'react';
import { formatFileSize } from '../lib/format';

interface AudioFileFieldProps {
  label: string;
  hint?: string;
  file: File | null;
  onChange: (file: File | null) => void;
  required?: boolean;
}

const ACCEPT = 'audio/*,.mp3,.wav,.flac,.ogg,.opus,.m4a,.aac';

/** 音频上传控件：显示已选文件的大小，并支持移除 */
export function AudioFileField({ label, hint, file, onChange, required = false }: AudioFileFieldProps) {
  const controlId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (file === null && inputRef.current !== null) {
      inputRef.current.value = '';
    }
  }, [file]);

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={controlId} className="text-xs text-dim">
        {label}
        {required && <span className="text-amber">（必填）</span>}
      </label>
      <input
        ref={inputRef}
        id={controlId}
        type="file"
        accept={ACCEPT}
        aria-describedby={hint === undefined ? undefined : `${controlId}-hint`}
        onChange={(event) => onChange(event.target.files?.[0] ?? null)}
        className="block w-full text-sm text-dim file:mr-3 file:rounded-sm file:border file:border-line file:bg-panel-2 file:px-3 file:py-1.5 file:text-sm file:text-silk hover:file:border-silk/40"
      />
      {file !== null && (
        <div className="flex items-center gap-3 text-xs text-dim">
          <span className="truncate font-mono">{file.name}</span>
          <span className="shrink-0">{formatFileSize(file.size)}</span>
          <button type="button" onClick={() => onChange(null)} className="shrink-0 text-rec hover:underline">
            移除
          </button>
        </div>
      )}
      {hint !== undefined && (
        <p id={`${controlId}-hint`} className="text-[11px] leading-4 text-dim/80">
          {hint}
        </p>
      )}
    </div>
  );
}
