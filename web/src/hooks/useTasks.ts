import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, toErrorMessage, type TaskFiles } from '../api/client';
import type { TaskView } from '../api/types';

const POLL_INTERVAL_MS = 2_500;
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

/** 任务历史与轮询：进行中的任务每 2.5 秒向网关查询一次，页面隐藏时暂停 */
export function useTasks(): UseTasksResult {
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const tasksRef = useRef<TaskView[]>([]);
  const removedIdsRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const commit = useCallback((next: TaskView[]) => {
    tasksRef.current = next;
    setTasks(next);
  }, []);

  const showNotice = useCallback((tone: NoticeTone, message: string) => {
    setNotice({ id: Date.now(), tone, message });
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await api.listTasks(HISTORY_PAGE_SIZE, 0);
      if (!isMountedRef.current) return;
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

  useEffect(() => {
    if (activeKey.length === 0) return;
    const taskIds = activeKey.split(',');
    let isCancelled = false;

    const poll = async (): Promise<void> => {
      if (document.hidden) return;
      try {
        const response = await api.queryTasks(taskIds);
        if (isCancelled) return;

        const previous = tasksRef.current;
        const visible = response.tasks.filter((task) => !removedIdsRef.current.has(task.taskId));
        const transition = detectTransition(previous, visible);
        commit(mergeTasks(previous, visible));
        if (transition !== null) setNotice(transition);
      } catch (caught) {
        // 轮询失败（网络抖动或上游重启）不打断界面，下一轮自动重试
        console.warn('轮询任务状态失败', caught);
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, POLL_INTERVAL_MS);

    return () => {
      isCancelled = true;
      window.clearInterval(timer);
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
      await api.deleteTask(taskId);
      removedIdsRef.current.add(taskId);
      commit(tasksRef.current.filter((task) => task.taskId !== taskId));
    },
    [commit],
  );

  const clear = useCallback(async () => {
    const removedIds = tasksRef.current.map((task) => task.taskId);
    await api.clearTasks();
    for (const taskId of removedIds) removedIdsRef.current.add(taskId);
    commit([]);
  }, [commit]);

  return { tasks, isLoading, error, notice, showNotice, dismissNotice, submit, remove, clear, refresh };
}
