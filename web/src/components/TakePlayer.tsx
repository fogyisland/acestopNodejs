import { Check, ChevronDown, Copy, Download, Loader2, Pause, Play } from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { buildAudioUrl } from '../api/client';
import type { TaskOutput } from '../api/types';
import { getSharedAudioContext, resumeSharedAudioContext } from '../lib/audioContext';
import { formatDuration } from '../lib/format';
import { announcePlay, subscribePlayback } from '../lib/playbackBus';

const EMPTY_LEVELS = [0, 0, 0, 0, 0];
const BAND_RANGES: Array<[number, number]> = [
  [1, 3],
  [3, 6],
  [6, 12],
  [12, 20],
  [20, 32],
];
const MIN_BAR_SCALE = 0.2;
/** 电平表刷新间隔：30fps 足够顺滑，同时明显降低长时间播放时的 CPU 占用 */
const METER_FRAME_INTERVAL_MS = 33;

const TIME_SIGNATURE_LABELS: Record<string, string> = {
  '2': '2/4',
  '3': '3/4',
  '4': '4/4',
  '6': '6/8',
};

interface TakePlayerProps {
  playerId: string;
  output: TaskOutput;
  downloadName: string;
}

interface MetaItemProps {
  label: string;
  value: string;
}

function MetaItem({ label, value }: MetaItemProps) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-dim">{label}</dt>
      <dd className="truncate font-mono text-xs text-silk">{value}</dd>
    </div>
  );
}

/**
 * 单条录音的播放器：播放键、实时电平、进度条、下载与元数据。
 * 音频懒加载（preload="none"），只有真正点击播放时才请求文件；
 * 电平来自 Web Audio 的频谱分析，是真实的响度读数；不支持时保持静止。
 */
function TakePlayerInner({ playerId, output, downloadName }: TakePlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const rangeRef = useRef<HTMLInputElement>(null);
  const timeTextRef = useRef<HTMLSpanElement>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const frameRef = useRef<number | null>(null);
  const lastMeterAtRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  /** 当前进度与总时长只写 DOM，不触发 React 重渲染（播放时每秒 4 次以上的 timeupdate） */
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [loadedDuration, setLoadedDuration] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  /** 把进度同步到进度条和时长文本（直接操作 DOM，避开整卡重渲染） */
  const syncProgressUi = useCallback((time: number, duration: number) => {
    currentTimeRef.current = time;
    if (duration > 0) durationRef.current = duration;
    const total = durationRef.current;
    const clampedTime = total > 0 ? Math.min(time, total) : time;
    const percent = total > 0 ? Math.min(100, (clampedTime / total) * 100) : 0;
    const range = rangeRef.current;
    if (range !== null) {
      range.max = String(total > 0 ? total : 0);
      range.value = String(clampedTime);
      range.style.setProperty('--range-progress', `${percent.toFixed(2)}%`);
    }
    const label = timeTextRef.current;
    if (label !== null) {
      label.textContent = `${formatDuration(clampedTime)} / ${formatDuration(total > 0 ? total : output.metas.duration)}`;
    }
  }, [output.metas.duration]);

  const applyLevels = useCallback((values: readonly number[]) => {
    values.forEach((value, index) => {
      const bar = barRefs.current[index];
      if (bar !== null && bar !== undefined) {
        bar.style.transform = `scaleY(${(MIN_BAR_SCALE + value * (1 - MIN_BAR_SCALE)).toFixed(3)})`;
      }
    });
  }, []);

  const stopMeter = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    lastMeterAtRef.current = 0;
    applyLevels(EMPTY_LEVELS);
  }, [applyLevels]);

  const prepareAnalyser = useCallback(() => {
    const audio = audioRef.current;
    if (audio === null || sourceRef.current !== null) return;
    const context = getSharedAudioContext();
    if (context === null) return;

    try {
      const source = context.createMediaElementSource(audio);
      const analyser = context.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.75;
      source.connect(analyser);
      analyser.connect(context.destination);
      contextRef.current = context;
      analyserRef.current = analyser;
      sourceRef.current = source;
    } catch (caught) {
      console.warn('无法初始化音频分析器，电平显示将保持静止', caught);
    }
  }, []);

  const startMeter = useCallback(() => {
    const analyser = analyserRef.current;
    if (analyser === null || frameRef.current !== null) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const context = contextRef.current;
    if (context !== null) resumeSharedAudioContext(context);

    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = (now: number): void => {
      if (now - lastMeterAtRef.current >= METER_FRAME_INTERVAL_MS) {
        lastMeterAtRef.current = now;
        analyser.getByteFrequencyData(data);
        for (let band = 0; band < BAND_RANGES.length; band += 1) {
          const range = BAND_RANGES[band];
          if (range === undefined) continue;
          const [start, end] = range;
          let sum = 0;
          for (let index = start; index < end; index += 1) sum += data[index] ?? 0;
          const level = Math.min(1, sum / ((end - start) * 255));
          const bar = barRefs.current[band];
          if (bar !== null && bar !== undefined) {
            bar.style.transform = `scaleY(${(MIN_BAR_SCALE + level * (1 - MIN_BAR_SCALE)).toFixed(3)})`;
          }
        }
      }
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => {
    return subscribePlayback((playingId) => {
      if (playingId !== playerId) audioRef.current?.pause();
    });
  }, [playerId]);

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      try {
        sourceRef.current?.disconnect();
        analyserRef.current?.disconnect();
      } catch {
        // 节点已断开时忽略
      }
      sourceRef.current = null;
      analyserRef.current = null;
      contextRef.current = null;
    };
  }, []);

  const handleToggle = (): void => {
    const audio = audioRef.current;
    if (audio === null) return;

    if (audio.paused) {
      prepareAnalyser();
      if (contextRef.current !== null) resumeSharedAudioContext(contextRef.current);
      announcePlay(playerId);
      if (audio.readyState < 2) setIsBuffering(true);
      void audio.play().catch((error: unknown) => {
        console.warn('播放失败', error);
        setIsBuffering(false);
        setPlaybackError('浏览器拒绝了播放请求，请再试一次');
      });
    } else {
      audio.pause();
    }
  };

  const handleSeek = (value: number): void => {
    const audio = audioRef.current;
    if (audio === null) return;
    if (audio.readyState < 1) {
      pendingSeekRef.current = value;
      syncProgressUi(value, durationRef.current);
      return;
    }
    audio.currentTime = value;
    syncProgressUi(value, durationRef.current);
  };

  const handleCopyLyrics = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(output.lyrics);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      console.warn('复制歌词失败', error);
    }
  };

  const timeSignature = output.metas.timeSignature;
  const hasDetails = output.lyrics.length > 0 || output.prompt.length > 0;
  // 未加载音频前先用任务元数据里的时长，避免每个播放器为了显示时长去预读文件
  const duration = loadedDuration > 0 ? loadedDuration : (output.metas.duration ?? 0);

  // 状态切换时同步一次进度显示（不参与每次 timeupdate 渲染）
  useEffect(() => {
    durationRef.current = duration;
    syncProgressUi(currentTimeRef.current, duration);
  }, [duration, syncProgressUi]);

  return (
    <div className="group rounded-sm border border-line bg-ink p-3 transition-colors hover:border-silk/20">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={handleToggle}
          aria-label={isPlaying ? '暂停' : '播放'}
          className="flex size-10 shrink-0 items-center justify-center rounded-full border border-amber bg-amber text-ink shadow-[0_0_0_0_rgba(255,178,36,0.35)] transition-all hover:bg-amber/90 hover:shadow-[0_0_0_4px_rgba(255,178,36,0.15)] active:scale-95"
        >
          {isBuffering && !isPlaying ? (
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          ) : isPlaying ? (
            <Pause aria-hidden="true" className="size-4" />
          ) : (
            <Play aria-hidden="true" className="ml-0.5 size-4" />
          )}
        </button>

        <div aria-hidden="true" className="flex h-8 shrink-0 items-end gap-0.5">
          {EMPTY_LEVELS.map((_, index) => (
            <span
              key={index}
              ref={(element) => {
                barRefs.current[index] = element;
              }}
              className="h-full w-1.5 origin-bottom rounded-[1px] bg-signal/85 transition-transform duration-75"
              style={{ transform: `scaleY(${MIN_BAR_SCALE})` }}
            />
          ))}
        </div>

        <span className="hidden font-mono text-[11px] tracking-wider text-dim sm:inline">
          TAKE {String(output.index + 1).padStart(2, '0')}
        </span>

        <span ref={timeTextRef} className="ml-auto font-mono text-xs tabular-nums text-dim">
          {formatDuration(0)} / {formatDuration(duration)}
        </span>

        <a
          href={buildAudioUrl(output.audioUrl, { download: true, filename: downloadName })}
          download={downloadName}
          aria-label={`下载 ${downloadName}`}
          title="下载音频"
          className="inline-flex size-9 items-center justify-center rounded-sm text-dim transition-colors hover:bg-panel-2 hover:text-silk"
        >
          <Download aria-hidden="true" className="size-4" />
        </a>
      </div>

      <input
        ref={rangeRef}
        type="range"
        min={0}
        max={duration > 0 ? duration : 0}
        step={0.1}
        defaultValue={0}
        aria-label="播放进度"
        onChange={(event) => handleSeek(Number(event.target.value))}
        className="mt-1.5 block h-6 w-full cursor-pointer"
      />

      <audio
        ref={audioRef}
        src={output.audioUrl}
        preload="none"
        onPlay={() => {
          setIsPlaying(true);
          setIsBuffering(false);
          setPlaybackError(null);
          startMeter();
        }}
        onPause={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          stopMeter();
        }}
        onEnded={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          stopMeter();
          syncProgressUi(0, durationRef.current);
        }}
        onWaiting={() => setIsBuffering(true)}
        onPlaying={() => setIsBuffering(false)}
        onCanPlay={() => setIsBuffering(false)}
        onTimeUpdate={() => syncProgressUi(audioRef.current?.currentTime ?? 0, durationRef.current)}
        onLoadedMetadata={() => {
          const audio = audioRef.current;
          if (audio === null) return;
          if (Number.isFinite(audio.duration) && audio.duration > 0) setLoadedDuration(audio.duration);
          if (pendingSeekRef.current !== null) {
            audio.currentTime = pendingSeekRef.current;
            syncProgressUi(pendingSeekRef.current, durationRef.current);
            pendingSeekRef.current = null;
          }
        }}
        onError={() => {
          setIsPlaying(false);
          setIsBuffering(false);
          stopMeter();
          setPlaybackError('音频加载失败，文件可能已被推理服务清理');
        }}
      />

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
        <MetaItem label="速度" value={output.metas.bpm === null ? '—' : `${output.metas.bpm} BPM`} />
        <MetaItem label="调性" value={output.metas.keyScale.length > 0 ? output.metas.keyScale : '—'} />
        <MetaItem
          label="拍号"
          value={timeSignature.length > 0 ? (TIME_SIGNATURE_LABELS[timeSignature] ?? timeSignature) : '—'}
        />
        <MetaItem label="时长" value={formatDuration(output.metas.duration)} />
      </dl>

      {hasDetails && (
        <div className="mt-3 border-t border-line pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((previous) => !previous)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-sm px-1.5 py-1 text-xs text-dim transition-colors hover:text-silk"
            >
              <ChevronDown
                aria-hidden="true"
                className={`size-3.5 transition-transform duration-200 ${showDetails ? 'rotate-180' : ''}`}
              />
              {showDetails ? '收起歌词与描述' : '查看歌词与描述'}
            </button>
            {output.lyrics.length > 0 && (
              <button
                type="button"
                onClick={() => void handleCopyLyrics()}
                className="inline-flex min-h-8 items-center gap-1 rounded-sm px-2 py-1 text-[11px] text-dim transition-colors hover:bg-panel-2 hover:text-silk"
              >
                {copied ? (
                  <Check aria-hidden="true" className="size-3 text-signal" />
                ) : (
                  <Copy aria-hidden="true" className="size-3" />
                )}
                {copied ? '已复制' : '复制歌词'}
              </button>
            )}
          </div>
          {showDetails && (
            <div className="mt-2 grid gap-3 animate-fade-in">
              {output.prompt.length > 0 && (
                <div>
                  <p className="text-[11px] text-dim">模型采用的描述</p>
                  <p className="mt-0.5 text-sm leading-6 text-silk/90">{output.prompt}</p>
                </div>
              )}
              {output.lyrics.length > 0 && (
                <div>
                  <p className="text-[11px] text-dim">歌词</p>
                  <pre className="mt-0.5 max-h-64 overflow-y-auto whitespace-pre-wrap font-sans text-sm leading-6 text-silk/90">
                    {output.lyrics}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {(output.seedValue.length > 0 || output.ditModel.length > 0) && (
        <p className="mt-2 font-mono text-[11px] text-dim/90">
          {output.ditModel.length > 0 && <span>{output.ditModel}</span>}
          {output.ditModel.length > 0 && output.seedValue.length > 0 && <span className="mx-2">/</span>}
          {output.seedValue.length > 0 && <span>seed {output.seedValue}</span>}
        </p>
      )}

      {playbackError !== null && (
        <p role="alert" className="mt-2 text-xs text-rec">
          {playbackError}
        </p>
      )}
    </div>
  );
}

export const TakePlayer = memo(TakePlayerInner);
