import { spawn, type ChildProcess } from 'node:child_process';

/**
 * 结束子进程及其整棵进程树。
 *
 * 直接 kill 只会结束直接子进程：像 `uv run xxx` 这类包装命令真正的服务进程是它的孙子进程，
 * 会继续占着显存。Windows 用 taskkill /T 结束整棵树，POSIX 用进程组信号。
 */
export function killProcessTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
  const pid = child.pid;
  if (pid === undefined) {
    child.kill(signal);
    return;
  }

  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => {
      // taskkill 不可用时退回直接 kill
      child.kill(signal);
    });
    return;
  }

  try {
    // 需要 spawn 时带 detached:true 才能对进程组发信号
    process.kill(-pid, signal);
  } catch {
    child.kill(signal);
  }
}
