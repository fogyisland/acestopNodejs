import { useCallback, useEffect, useRef, useState } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { InitModelResponse, ModelsResponse, PlatformHealth, StatsResponse } from '../api/types';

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

/** 推理服务的健康状态、统计与模型清单；页面可见时定时刷新 */
export function usePlatform(): PlatformState {
  const [health, setHealth] = useState<PlatformHealth | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const nextHealth = await api.health();
      if (!isMountedRef.current) return;
      setHealth(nextHealth);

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
      if (isMountedRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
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
