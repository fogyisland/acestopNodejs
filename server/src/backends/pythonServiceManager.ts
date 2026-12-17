import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';
import { AppError } from '../errors.js';
import { killProcessTree } from '../utils/processTree.js';

export interface PythonServiceManagerOptions {
  /** 启动命令，例如 uv */
  command: string;
  /** 启动参数，例如 ["run", "acestep-api"] */
  args: string[];
  /** 工作目录，一般是 acestep-api 的源码目录 */
  cwd: string;
  /** 健康检查：返回 true 表示服务可用 */
  waitForHealth: () => Promise<boolean>;
  readyTimeoutMs: number;
  logger: Logger;
  pollIntervalMs?: number;
  /** 传给子进程的额外环境变量（例如指定监听端口） */
  env?: Record<string, string>;
}

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const STOP_TIMEOUT_MS = 8_000;
const MAX_LOG_LINE_LENGTH = 2_000;
const RECENT_OUTPUT_LINES = 12;

/**
 * Python 推理服务（acestep-api）的进程托管。
 *
 * 与 C++ 推理进程一样由 Node 拉起与停止：切换后端时把上一个后端的进程停掉，
 * 显存就不会被两个后端同时占住。
 */
export class PythonServiceManager {
  private readonly options: PythonServiceManagerOptions;
  private child: ChildProcess | null = null;
  private startPromise: Promise<void> | null = null;
  private isStopping = false;
  private ready = false;
  private outputBuffer = '';
  private lastStartError: string | null = null;
  private readonly recentLines: string[] = [];

  constructor(options: PythonServiceManagerOptions) {
    this.options = options;
  }

  isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  isReady(): boolean {
    return this.ready && this.isRunning();
  }

  /** 最近一次拉起失败的原因；健康检查不通时用它给出可操作的提示 */
  getLastStartError(): string | null {
    return this.lastStartError;
  }

  getRecentOutput(): readonly string[] {
    return this.recentLines;
  }

  /** 服务没起来就拉起并等健康检查通过；并发调用共享同一次启动 */
  ensureRunning(): Promise<void> {
    if (this.isReady()) return Promise.resolve();
    if (this.startPromise === null) {
      this.startPromise = this.start().finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  /**
   * 只把进程拉起来，不等健康检查。
   * 平台启动时用这个：不用为了一个后台推理服务把平台启动卡住几十秒。
   */
  startBackground(): Promise<void> {
    if (this.isRunning()) return Promise.resolve();
    if (this.startPromise === null) {
      this.startPromise = this.spawn().finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.ready = false;
    if (child === null) return;

    this.isStopping = true;
    try {
      // 进程已经退出：没有 exit 事件可等，直接返回
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((resolve) => {
        let isSettled = false;
        const settle = (): void => {
          if (isSettled) return;
          isSettled = true;
          clearTimeout(forceTimer);
          resolve();
        };
        // 兜底：即使 taskkill 未能触发 exit 事件，也不能让平台关闭永远挂起
        const forceTimer = setTimeout(() => {
          this.options.logger.warn('Python 推理服务未在限定时间内退出，强制结束');
          killProcessTree(child, 'SIGKILL');
          settle();
        }, STOP_TIMEOUT_MS);
        forceTimer.unref();

        child.once('exit', settle);
        killProcessTree(child);
      });
    } finally {
      this.isStopping = false;
      this.flushOutput();
    }
  }

  private async start(): Promise<void> {
    if (this.isRunning()) await this.stop();
    await this.spawn();

    const deadline = Date.now() + this.options.readyTimeoutMs;
    const pollInterval = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

    while (Date.now() < deadline) {
      if (!this.isRunning()) {
        const recent = this.getRecentOutput().slice(-5).join(' / ') || '（没有输出）';
        const message = `Python 推理服务启动失败。最近输出：${recent}`;
        this.lastStartError = message;
        throw new AppError(message, 502, 'UPSTREAM_ERROR');
      }
      if (await this.options.waitForHealth()) {
        this.ready = true;
        this.options.logger.info('Python 推理服务已就绪');
        return;
      }
      await delay(pollInterval);
    }

    await this.stop();
    const timeoutMessage = `Python 推理服务在 ${this.options.readyTimeoutMs} 毫秒内没有就绪`;
    this.lastStartError = timeoutMessage;
    throw new AppError(timeoutMessage, 504, 'UPSTREAM_TIMEOUT');
  }

  /** 拉起进程并把输出接到日志，不等待健康检查 */
  private async spawn(): Promise<void> {
    const { command, args, cwd, logger } = this.options;
    if (this.isRunning()) await this.stop();

    // 目录不存在时 spawn 会抛 ENOENT，报错信息完全看不出原因，
    // 这里提前检查，给出能照着做的提示。
    if (!existsSync(cwd)) {
      const message = `托管目录不存在：${cwd}。请先运行 scripts/setup-python-backend.ps1（Linux/macOS 用 .sh）准备推理环境。`;
      this.lastStartError = message;
      throw new AppError(message, 500, 'PYTHON_WORKDIR_MISSING');
    }

    logger.info({ command, args, cwd }, '正在自动拉起 Python 推理服务（平台托管模式）');
    this.lastStartError = null;
    const child = spawn(command, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // POSIX 下用独立进程组，才能在结束时连同孙进程一起收掉
      detached: process.platform !== 'win32',
      env: { ...process.env, ...this.options.env, UV_NO_SYNC: '1' },
    });
    this.child = child;

    child.stdout?.on('data', (chunk: Buffer) => this.handleOutput(chunk));
    child.stderr?.on('data', (chunk: Buffer) => this.handleOutput(chunk));
    child.once('exit', (code, signal) => {
      if (this.isStopping) return;
      this.ready = false;
      if (this.child === child) this.child = null;
      logger.warn({ code, signal }, 'Python 推理服务意外退出');
    });
  }

  private handleOutput(chunk: Buffer): void {
    const text = chunk.toString('utf8');
    this.outputBuffer += text;

    const lines = this.outputBuffer.split(/\r?\n/);
    this.outputBuffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      const text2 = trimmed.length > MAX_LOG_LINE_LENGTH ? `${trimmed.slice(0, MAX_LOG_LINE_LENGTH)}…` : trimmed;
      this.recentLines.push(text2);
      if (this.recentLines.length > RECENT_OUTPUT_LINES) this.recentLines.shift();
      this.options.logger.info({ source: 'acestep-api' }, text2);
    }
  }

  private flushOutput(): void {
    const rest = this.outputBuffer.trim();
    if (rest.length === 0) return;
    this.recentLines.push(rest);
    if (this.recentLines.length > RECENT_OUTPUT_LINES) this.recentLines.shift();
    this.outputBuffer = '';
  }
}
