import { useCallback, useEffect, useRef, useState } from 'react';
import { api, toErrorMessage } from '../api/client';
import type { InitModelResponse, ModelsResponse, PlatformHealth, StatsResponse } from '../api/types';

/** 面板打开时轮询更勤快；平时低频心跳，避免空闲时反复拉取统计与模型清单 */
const IDLE_POLL_INTERVAL_MS = 20_000;
const ACTIVE_POLL_INTERVAL_MS = 5_000;

export interface PlatformState {
  health: PlatformHealth | null;
  stats: StatsResponse | null;
  models: ModelsResponse | null;
  isLoading: boolean;
  error: string | null;
  refresh: (forceDetails?: boolean) => Promise<void>;
  switchModel: (modelName: string) => Promise<InitModelResponse>;
}

export interface PlatformOptions {
  /** 服务/训练/设置任一面板打开时为 true：加快轮询并顺带刷新统计与模型 */
  panelOpen?: boolean;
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

function statsEqual(left: StatsResponse | null, right: StatsResponse): boolean {
  if (left === null) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function modelsEqual(left: ModelsResponse | null, right: ModelsResponse): boolean {
  if (left === null) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 推理服务的健康状态、统计与模型清单；面板打开时加快，面板关闭时只低频检查健康 */
export function usePlatform(options: PlatformOptions = {}): PlatformState {
  const panelOpen = options.panelOpen ?? false;
  const [health, setHealth] = useState<PlatformHealth | null>(null);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const lastFetchAtRef = useRef(0);
  const hasLoadedModelsRef = useRef(false);
  const panelOpenRef = useRef(panelOpen);
  panelOpenRef.current = panelOpen;
  const modelsRef = useRef<ModelsResponse | null>(null);
  const statsRef = useRef<StatsResponse | null>(null);
  statsRef.current = stats;
  modelsRef.current = models;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (forceDetails = false) => {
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

        const needDetails = forceDetails || panelOpenRef.current || !hasLoadedModelsRef.current;
        if (!needDetails) return;

        const [statsResult, modelsResult] = await Promise.allSettled([api.stats(), api.models()]);
        if (!isMountedRef.current) return;

        if (statsResult.status === 'fulfilled') {
          if (!statsEqual(statsRef.current, statsResult.value)) setStats(statsResult.value);
        }
        if (modelsResult.status === 'fulfilled') {
          hasLoadedModelsRef.current = true;
          if (!modelsEqual(modelsRef.current, modelsResult.value)) setModels(modelsResult.value);
        }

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
    const interval = panelOpen ? ACTIVE_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;

    const loop = (): void => {
      if (isCancelled || document.hidden || timer !== null) return;
      timer = window.setTimeout(async () => {
        timer = null;
        if (!document.hidden) await refresh();
        loop();
      }, interval);
    };

    const handleVisibility = (): void => {
      if (document.hidden) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        return;
      }
      if (timer === null) {
        if (Date.now() - lastFetchAtRef.current >= interval) void refresh();
        loop();
      }
    };

    void refresh(panelOpen);
    loop();
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      isCancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [refresh, panelOpen]);

  const switchModel = useCallback(
    async (modelName: string) => {
      const result = await api.initModel({ model: modelName });
      hasLoadedModelsRef.current = false;
      await refresh(true);
      return result;
    },
    [refresh],
  );

  return { health, stats, models, isLoading, error, refresh, switchModel };
}
