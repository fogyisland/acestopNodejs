import { Download, Pause, Play } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { buildAudioUrl } from '../api/client';
import type { TaskOutput } from '../api/types';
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
    <div>
      <dt className="text-[11px] text-dim">{label}</dt>
      <dd className="font-mono text-xs text-silk">{value}</dd>
    </div>
  );
}

/**
 * 单条录音的播放器：播放键、实时电平、进度条、下载与元数据。
 * 电平来自 Web Audio 的频谱分析，是真实的响度读数；不支持时保持静止。
 */
export function TakePlayer({ playerId, output, downloadName }: TakePlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const frameRef = useRef<number | null>(null);
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [showDetails, setShowDetails] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  const applyLevels = useCallback((values: number[]) => {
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
    applyLevels(EMPTY_LEVELS);
  }, [applyLevels]);

  const prepareAnalyser = useCallback(() => {
    const audio = audioRef.current;
    if (audio === null || contextRef.current !== null || typeof window.AudioContext !== 'function') return;

    try {
      const context = new window.AudioContext();
      const source = context.createMediaElementSource(audio);
      const analyser = context.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.75;
      source.connect(analyser);
      analyser.connect(context.destination);
      contextRef.current = context;
      analyserRef.current = analyser;
    } catch (caught) {
      console.warn('无法初始化音频分析器，电平显示将保持静止', caught);
    }
  }, []);

  const startMeter = useCallback(() => {
    const analyser = analyserRef.current;
    if (analyser === null || frameRef.current !== null) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const context = contextRef.current;
    if (context !== null && context.state === 'suspended') {
      void context.resume().catch((error: unknown) => console.warn('恢复音频上下文失败', error));
    }

    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = (): void => {
      analyser.getByteFrequencyData(data);
      applyLevels(
        BAND_RANGES.map(([start, end]) => {
          let sum = 0;
          for (let index = start; index < end; index += 1) sum += data[index] ?? 0;
          return Math.min(1, sum / ((end - start) * 255));
        }),
      );
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
  }, [applyLevels]);

  useEffect(() => {
    return subscribePlayback((playingId) => {
      if (playingId !== playerId) audioRef.current?.pause();
    });
  }, [playerId]);

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      const context = contextRef.current;
      contextRef.current = null;
      analyserRef.current = null;
      if (context !== null && context.state !== 'closed') {
        void context.close().catch((error: unknown) => console.warn('关闭音频上下文失败', error));
      }
    };
  }, []);

  const handleToggle = (): void => {
    const audio = audioRef.current;
    if (audio === null) return;

    if (audio.paused) {
      prepareAnalyser();
      announcePlay(playerId);
      void audio.play().catch((error: unknown) => {
        console.warn('播放失败', error);
        setPlaybackError('浏览器拒绝了播放请求，请再试一次');
      });
    } else {
      audio.pause();
    }
  };

  const handleSeek = (value: number): void => {
    const audio = audioRef.current;
    if (audio === null) return;
    audio.currentTime = value;
    setCurrentTime(value);
  };

  const timeSignature = output.metas.timeSignature;
  const hasDetails = output.lyrics.length > 0 || output.prompt.length > 0;
  const progressPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="border border-line bg-ink p-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={handleToggle}
          aria-label={isPlaying ? '暂停' : '播放'}
          className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-amber bg-amber text-ink hover:bg-amber/90"
        >
          {isPlaying ? <Pause aria-hidden="true" className="size-4" /> : <Play aria-hidden="true" className="size-4" />}
        </button>

        <div aria-hidden="true" className="flex h-8 items-end gap-0.5">
          {EMPTY_LEVELS.map((_, index) => (
            <span
              key={index}
              ref={(element) => {
                barRefs.current[index] = element;
              }}
              className="h-full w-2 origin-bottom bg-signal"
              style={{ transform: `scaleY(${MIN_BAR_SCALE})` }}
            />
          ))}
        </div>

        <span className="font-mono text-xs text-dim">TAKE {String(output.index + 1).padStart(2, '0')}</span>

        <span className="ml-auto font-mono text-xs text-dim">
          {formatDuration(currentTime)} / {formatDuration(duration)}
        </span>

        <a
          href={buildAudioUrl(output.audioUrl, { download: true, filename: downloadName })}
          download={downloadName}
          aria-label={`下载 ${downloadName}`}
          className="rounded-sm p-1.5 text-dim hover:text-silk"
        >
          <Download aria-hidden="true" className="size-4" />
        </a>
      </div>

      <input
        type="range"
        min={0}
        max={duration > 0 ? duration : 0}
        step={0.1}
        value={Math.min(currentTime, duration > 0 ? duration : 0)}
        aria-label="播放进度"
        onChange={(event) => handleSeek(Number(event.target.value))}
        style={{ '--range-progress': `${progressPercent.toFixed(2)}%` } as CSSProperties}
        className="mt-2 block h-4 w-full"
      />

      <audio
        ref={audioRef}
        src={output.audioUrl}
        preload="metadata"
        onPlay={() => {
          setIsPlaying(true);
          setPlaybackError(null);
          startMeter();
        }}
        onPause={() => {
          setIsPlaying(false);
          stopMeter();
        }}
        onEnded={() => {
          setIsPlaying(false);
          stopMeter();
        }}
        onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime ?? 0)}
        onLoadedMetadata={() => setDuration(audioRef.current?.duration ?? 0)}
        onError={() => {
          setIsPlaying(false);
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
          <button
            type="button"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((previous) => !previous)}
            className="text-xs text-dim hover:text-silk"
          >
            {showDetails ? '收起歌词与描述' : '查看歌词与描述'}
          </button>
          {showDetails && (
            <div className="mt-2 grid gap-3">
              {output.prompt.length > 0 && (
                <div>
                  <p className="text-[11px] text-dim">模型采用的描述</p>
                  <p className="mt-0.5 text-sm leading-6 text-silk/90">{output.prompt}</p>
                </div>
              )}
              {output.lyrics.length > 0 && (
                <div>
                  <p className="text-[11px] text-dim">歌词</p>
                  <pre className="mt-0.5 whitespace-pre-wrap font-sans text-sm leading-6 text-silk/90">
                    {output.lyrics}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {(output.seedValue.length > 0 || output.ditModel.length > 0) && (
        <p className="mt-2 font-mono text-[11px] text-dim">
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
