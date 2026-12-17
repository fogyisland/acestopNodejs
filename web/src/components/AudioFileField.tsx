import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { FileAudio, Upload, X } from 'lucide-react';
import { formatFileSize } from '../lib/format';

interface AudioFileFieldProps {
  label: string;
  hint?: string;
  file: File | null;
  onChange: (file: File | null) => void;
  required?: boolean;
}

const ACCEPT = 'audio/*,.mp3,.wav,.flac,.ogg,.opus,.m4a,.aac';

/** 音频上传控件：拖拽或点击选择，显示文件名与大小，并支持移除 */
export function AudioFileField({ label, hint, file, onChange, required = false }: AudioFileFieldProps) {
  const controlId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    if (file === null && inputRef.current !== null) {
      inputRef.current.value = '';
    }
  }, [file]);

  const handleDrop = (event: DragEvent<HTMLLabelElement>): void => {
    event.preventDefault();
    setIsDragging(false);
    const dropped = event.dataTransfer.files?.[0] ?? null;
    if (dropped !== null) onChange(dropped);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={controlId} className="text-xs font-medium text-dim">
        {label}
        {required && <span className="ml-0.5 text-amber">（必填）</span>}
      </label>

      {file === null ? (
        <label
          htmlFor={controlId}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-sm border border-dashed px-3 py-4 text-center transition-colors ${
            isDragging ? 'border-amber bg-amber/10 text-amber' : 'border-line bg-ink text-dim hover:border-silk/30 hover:text-silk'
          }`}
        >
          <Upload aria-hidden="true" className="size-4" />
          <span className="text-xs">点击或拖拽音频到此处</span>
          <span className="text-[11px] text-dim/70">支持 MP3 / WAV / FLAC / OGG / OPUS / M4A</span>
        </label>
      ) : (
        <div className="flex items-center gap-2 rounded-sm border border-line bg-ink px-2.5 py-1.5">
          <FileAudio aria-hidden="true" className="size-4 shrink-0 text-amber" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-xs text-silk" title={file.name}>
              {file.name}
            </p>
            <p className="font-mono text-[11px] text-dim">{formatFileSize(file.size)}</p>
          </div>
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label={`移除 ${file.name}`}
            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-sm border border-line px-2 text-[11px] text-dim transition-colors hover:border-rec/50 hover:text-rec"
          >
            <X aria-hidden="true" className="size-3" />
            移除
          </button>
        </div>
      )}

      <input
        ref={inputRef}
        id={controlId}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        aria-describedby={hint === undefined ? undefined : `${controlId}-hint`}
        onChange={(event) => {
          const selected = event.target.files?.[0] ?? null;
          if (selected !== null) onChange(selected);
        }}
      />

      {hint !== undefined && (
        <p id={`${controlId}-hint`} className="text-[11px] leading-4 text-dim/80">
          {hint}
        </p>
      )}
    </div>
  );
}
