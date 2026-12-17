import { useCallback, useEffect, useRef, useState } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { InitModelResponse, ModelsResponse, PlatformHealth, StatsResponse } from '../api/types';

/** 面板打开时轮询更勤快，平时降低频率减少请求 */
const POLL_INTERVAL_MS = 8_000;

export interface PlatformState {
  health: PlatformHealth | null;
  stats: StatsResponse | null;
  models: ModelsResponse | null;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  switchModel: (modelName: string) => Promise<InitModelResponse>;
}

function healthEqual(left: PlatformHealth | null, right: PlatformHealth | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  const a = left.upstream;
  const b = right.upstream;
  return (
    left.status === right.status &&
    left.platform.uptimeSeconds === right.platform.uptimeSeconds &&
    a.reachable === b.reachable &&
    a.backend === b.backend &&
    a.loadedModel === b.loadedModel &&
    a.loadedLmModel === b.loadedLmModel &&
    a.modelsInitialized === b.modelsInitialized &&
    a.llmInitialized === b.llmInitialized &&
    a.error?.message === b.error?.message &&
    left.cloudLlm?.configured === right.cloudLlm?.configured &&
    left.cloudLlm?.model === right.cloudLlm?.model &&
    left.platform.host === right.platform.host &&
    left.platform.port === right.platform.port
  );
}

/** 推理服务的健康状态、统计与模型清单；页面可见时定时刷新，面板打开时加快 */
export function usePlatform(): PlatformState {
  const [health, setHealth] = useState<PlatformHealth | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const lastFetchAtRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    // 并发调用合并到同一个在途请求，避免面板刷新与定时轮询重复打上游
    if (inFlightRef.current !== null) return inFlightRef.current;
    const task = (async () => {
      try {
        const nextHealth = await api.health();
        if (!isMountedRef.current) return;
        setHealth((previous) => (healthEqual(previous, nextHealth) ? previous : nextHealth));

        if (!nextHealth.upstream.reachable) {
          setStats(null);
          setError(null);
          return;
        }

        const [statsResult, modelsResult] = await Promise.allSettled([api.stats(), api.models()]);
        if (!isMountedRef.current) return;

        if (statsResult.status === 'fulfilled') setStats(statsResult.value);
        if (modelsResult.status === 'fulfilled') setModels(modelsResult.value);

        const failure = [statsResult, modelsResult].find((result) => result.status === 'rejected');
        setError(failure?.status === 'rejected' ? toErrorMessage(failure.reason) : null);
      } catch (caught) {
        if (!isMountedRef.current) return;
        setError(toErrorMessage(caught));
      } finally {
        lastFetchAtRef.current = Date.now();
        if (isMountedRef.current) setIsLoading(false);
      }
    })();
    inFlightRef.current = task;
    try {
      await task;
    } finally {
      if (inFlightRef.current === task) inFlightRef.current = null;
    }
  }, []);

  useEffect(() => {
    let isCancelled = false;
    let timer: number | null = null;

    const loop = (): void => {
      if (isCancelled || document.hidden || timer !== null) return;
      timer = window.setTimeout(async () => {
        timer = null;
        if (!document.hidden) await refresh();
        loop();
      }, POLL_INTERVAL_MS);
    };

    const handleVisibility = (): void => {
      if (document.hidden) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        return;
      }
      if (timer === null) {
        // 页面切回来时如果距离上次刷新已经超过轮询间隔，立即补一次
        if (Date.now() - lastFetchAtRef.current >= POLL_INTERVAL_MS) void refresh();
        loop();
      }
    };

    void refresh();
    loop();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      isCancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [refresh]);

  const switchModel = useCallback(
    async (modelName: string) => {
      const result = await api.initModel({ model: modelName });
      await refresh();
      return result;
    },
    [refresh],
  );

  return { health, stats, models, isLoading, error, refresh, switchModel };
}
