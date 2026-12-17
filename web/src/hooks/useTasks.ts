import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, toErrorMessage, type TaskFiles } from '../api/client';
import type { TaskView } from '../api/types';

const POLL_INTERVAL_MS = 2_500;
/** 空闲心跳：没有进行中任务时用较低频率刷新列表，及时发现其他标签页/设备新建的任务 */
const IDLE_REFRESH_INTERVAL_MS = 15_000;
const NOTICE_TIMEOUT_MS = 6_000;
const HISTORY_PAGE_SIZE = 100;

export type NoticeTone = 'success' | 'error' | 'info';

export interface Notice {
  id: number;
  tone: NoticeTone;
  message: string;
}

export interface UseTasksResult {
  tasks: TaskView[];
  isLoading: boolean;
  error: string | null;
  notice: Notice | null;
  showNotice: (tone: NoticeTone, message: string) => void;
  dismissNotice: () => void;
  submit: (payload: Record<string, unknown>, files: TaskFiles) => Promise<TaskView>;
  remove: (taskId: string) => Promise<void>;
  /** 批量删除：乐观移除，任一失败时整体回滚并提示 */
  removeMany: (taskIds: string[]) => Promise<void>;
  clear: () => Promise<void>;
  refresh: () => Promise<void>;
}

export function isActiveTask(task: TaskView): boolean {
  return task.status === 'queued' || task.status === 'running';
}

function mergeTasks(previous: TaskView[], incoming: TaskView[]): TaskView[] {
  const byId = new Map(previous.map((task) => [task.taskId, task]));
  for (const task of incoming) {
    byId.set(task.taskId, task);
  }
  return [...byId.values()].sort((left, right) => right.createdAt - left.createdAt);
}

/** 找出本轮从“进行中”变为“已结束”的任务，用于提示用户 */
function detectTransition(previous: TaskView[], incoming: TaskView[]): Notice | null {
  const previousById = new Map(previous.map((task) => [task.taskId, task]));
  for (const task of incoming) {
    const before = previousById.get(task.taskId);
    if (before !== undefined && isActiveTask(before) && !isActiveTask(task)) {
      if (task.status === 'succeeded') {
        return { id: Date.now(), tone: 'success', message: '生成完成，可以播放了' };
      }
      return { id: Date.now(), tone: 'error', message: `生成失败：${task.error ?? '未知错误'}` };
    }
  }
  return null;
}

/** 任务内容是否与上一份完全一致：一致时不触发重渲染 */
function tasksEqual(left: TaskView[], right: TaskView[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === b) continue;
    if (a === undefined || b === undefined) return false;
    if (
      a.taskId !== b.taskId ||
      a.status !== b.status ||
      a.updatedAt !== b.updatedAt ||
      a.stage !== b.stage ||
      a.progress !== b.progress ||
      a.queuePosition !== b.queuePosition ||
      a.error !== b.error ||
      a.outputs.length !== b.outputs.length
    ) {
      return false;
    }
  }
  return true;
}

/** 任务历史与轮询：有进行中任务时每 2.5 秒查询一次，空闲时降低频率，页面隐藏时暂停 */
export function useTasks(): UseTasksResult {
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const tasksRef = useRef<TaskView[]>([]);
  const removedIdsRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);
  const noticeIdRef = useRef(0);
  /** 上一次空闲心跳拿到的摘要签名，用于发现别处的新增/修改 */
  const idleSignatureRef = useRef<string>('');

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const commit = useCallback((next: TaskView[]) => {
    if (tasksEqual(tasksRef.current, next)) return;
    tasksRef.current = next;
    // 本地变更后让下一次空闲心跳做一次最新对比，避免签名过期导致漏刷新
    idleSignatureRef.current = '';
    setTasks(next);
  }, []);

  const showNotice = useCallback((tone: NoticeTone, message: string) => {
    noticeIdRef.current += 1;
    setNotice({ id: noticeIdRef.current, tone, message });
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await api.listTasks(HISTORY_PAGE_SIZE, 0);
      if (!isMountedRef.current) return;
      idleSignatureRef.current = '';
      commit(response.tasks.filter((task) => !removedIdsRef.current.has(task.taskId)));
      setError(null);
    } catch (caught) {
      if (!isMountedRef.current) return;
      setError(toErrorMessage(caught));
    } finally {
      if (isMountedRef.current) setIsLoading(false);
    }
  }, [commit]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeKey = useMemo(
    () =>
      tasks
        .filter(isActiveTask)
        .map((task) => task.taskId)
        .join(','),
    [tasks],
  );

  // 轮询：使用可取消的递归定时器，页面隐藏时暂停、恢复可见时立刻补查一次；
  // 请求在途时不会叠加，避免慢网络下请求堆积。
  // 没有进行中任务时也保留低频心跳（15 秒）刷新历史，发现别处新建或完成的任务。
  useEffect(() => {
    const hasActive = activeKey.length > 0;
    const taskIds = hasActive ? activeKey.split(',') : [];
    let isCancelled = false;
    let timer: number | null = null;
    let inFlight: AbortController | null = null;

    const pollActive = async (): Promise<void> => {
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      try {
        const response = await api.queryTasks(taskIds, controller.signal);
        if (isCancelled || controller.signal.aborted) return;

        const previous = tasksRef.current;
        const visible = response.tasks.filter((task) => !removedIdsRef.current.has(task.taskId));
        const transition = detectTransition(previous, visible);
        commit(mergeTasks(previous, visible));
        if (transition !== null && isMountedRef.current) setNotice(transition);
      } catch (caught) {
        if (controller.signal.aborted || isCancelled) return;
        // 轮询失败（网络抖动或上游重启）不打断界面，下一轮自动重试
        console.warn('轮询任务状态失败', caught);
      } finally {
        if (inFlight === controller) inFlight = null;
      }
    };

    const pollIdle = async (): Promise<void> => {
      try {
        // 空闲心跳只拿轻量摘要，发现变化才拉完整列表（避免每 15 秒传输全部任务正文）
        const summary = await api.tasksSummary();
        if (isCancelled) return;
        const signature = `${summary.total}:${summary.latestUpdatedAt}`;
        const previous = tasksRef.current;
        if (idleSignatureRef.current === signature && previous.length === summary.total) return;
        idleSignatureRef.current = signature;
        const response = await api.listTasks(HISTORY_PAGE_SIZE, 0);
        if (isCancelled) return;
        const visible = response.tasks.filter((task) => !removedIdsRef.current.has(task.taskId));
        // 空闲时只接受“新出现或已变更”的任务（同引用不触发重渲染）
        commit(visible.length === previous.length && visible.every((task, index) => task === previous[index]) ? previous : visible);
      } catch {
        // 空闲刷新失败同样静默，下一轮重试
      }
    };

    const schedule = (): void => {
      if (isCancelled) return;
      timer = window.setTimeout(() => {
        void runCycle();
      }, hasActive ? POLL_INTERVAL_MS : IDLE_REFRESH_INTERVAL_MS);
    };

    const runCycle = async (): Promise<void> => {
      if (isCancelled) return;
      timer = null;
      if (document.hidden) return;
      if (hasActive) await pollActive();
      else await pollIdle();
      schedule();
    };

    const handleVisibility = (): void => {
      if (document.hidden) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        inFlight?.abort();
        return;
      }
      if (timer === null) void runCycle();
    };

    // 有进行中任务时立即轮询一次，再进入定时节奏；空闲时等心跳周期
    if (hasActive) void runCycle();
    else schedule();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      isCancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      inFlight?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [activeKey, commit]);

  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const submit = useCallback(
    async (payload: Record<string, unknown>, files: TaskFiles) => {
      const created = await api.createTask(payload, files);
      removedIdsRef.current.delete(created.taskId);
      commit(mergeTasks(tasksRef.current, [created]));
      return created;
    },
    [commit],
  );

  const remove = useCallback(
    async (taskId: string) => {
      // 乐观更新：先从列表移除，失败时再重新拉取历史恢复
      const previous = tasksRef.current;
      removedIdsRef.current.add(taskId);
      commit(previous.filter((task) => task.taskId !== taskId));
      try {
        await api.deleteTask(taskId);
      } catch (caught) {
        removedIdsRef.current.delete(taskId);
        commit(previous);
        showNotice('error', toErrorMessage(caught));
      }
    },
    [commit, showNotice],
  );

  const removeMany = useCallback(
    async (taskIds: string[]) => {
      if (taskIds.length === 0) return;
      const previous = tasksRef.current;
      const idSet = new Set(taskIds);
      for (const taskId of taskIds) removedIdsRef.current.add(taskId);
      commit(previous.filter((task) => !idSet.has(task.taskId)));
      try {
        await Promise.all(taskIds.map((taskId) => api.deleteTask(taskId)));
      } catch (caught) {
        for (const taskId of taskIds) removedIdsRef.current.delete(taskId);
        commit(previous);
        showNotice('error', toErrorMessage(caught));
      }
    },
    [commit, showNotice],
  );

  const clear = useCallback(async () => {
    const previous = tasksRef.current;
    const removedIds = previous.map((task) => task.taskId);
    for (const taskId of removedIds) removedIdsRef.current.add(taskId);
    commit([]);
    try {
      await api.clearTasks();
    } catch (caught) {
      for (const taskId of removedIds) removedIdsRef.current.delete(taskId);
      commit(previous);
      showNotice('error', toErrorMessage(caught));
    }
  }, [commit, showNotice]);

  return { tasks, isLoading, error, notice, showNotice, dismissNotice, submit, remove, removeMany, clear, refresh };
}
