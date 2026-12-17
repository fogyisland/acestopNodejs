import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';
import { AppError } from '../../errors.js';
import { killProcessTree } from '../../utils/processTree.js';

export interface CppServerCommand {
  command: string;
  args: string[];
  cwd?: string | undefined;
}

export interface CppServerManagerOptions {
  command: CppServerCommand;
  /** 推理进程将要监听的地址，用于启动前检查端口是否被占用 */
  address: { host: string; port: number };
  /** 健康检查函数：通常由 CppServerClient.health 提供 */
  waitForHealth: () => Promise<void>;
  startupTimeoutMs: number;
  logger: Logger;
  pollIntervalMs?: number;
}

export interface ProcessExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const STOP_TIMEOUT_MS = 5_000;
const MAX_LOG_LINE_LENGTH = 2_000;
const RECENT_OUTPUT_LINES = 12;

function describeExit(exit: ProcessExitInfo | null): string {
  if (exit === null) return '未知原因';
  if (exit.signal !== null) return `信号 ${exit.signal}`;
  return `退出码 ${exit.code ?? '未知'}`;
}

/**
 * C++ 推理进程（ace-server）的生命周期管理：
 * 由 Node 拉起、等待健康检查通过、转发进程日志，并在平台关闭时结束进程。
 * 进程意外退出后不会自动重启，下一次任务会重新拉起，避免崩溃循环。
 */
export class CppServerManager {
  private readonly options: CppServerManagerOptions;
  private child: ChildProcess | null = null;
  private startPromise: Promise<void> | null = null;
  private lastExit: ProcessExitInfo | null = null;
  private isStopping = false;
  private ready = false;
  private outputBuffer = '';
  private readonly recentLines: string[] = [];

  constructor(options: CppServerManagerOptions) {
    this.options = options;
  }

  /** 进程是否存活（不代表已经就绪） */
  isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  /** 进程是否存活且已通过健康检查 */
  isReady(): boolean {
    return this.ready && this.isRunning();
  }

  getLastExit(): ProcessExitInfo | null {
    return this.lastExit;
  }

  /** 进程最近的输出行（最新在最后），用于在任务失败时给出原因 */
  getRecentOutput(): readonly string[] {
    return this.recentLines;
  }

  /**
   * 进程未就绪则拉起并等待健康检查通过；并发调用共享同一次启动。
   * 注意：进程存在但还在加载模型时也必须等待，不能只看进程是否存活。
   */
  ensureRunning(): Promise<void> {
    if (this.isReady()) return Promise.resolve();
    if (this.startPromise === null) {
      this.startPromise = this.start().finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.ensureRunning();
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
          this.options.logger.warn('C++ 推理进程未在限定时间内退出，强制结束');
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
    const { command, logger, startupTimeoutMs } = this.options;
    // 清理“存活但未就绪”的残留进程，保证从干净状态开始
    if (this.isRunning()) await this.stop();
    await this.assertPortAvailable();
    logger.info({ command: command.command, args: command.args }, '正在拉起 C++ 推理进程');

    let child: ChildProcess;
    try {
      child = spawn(command.command, command.args, {
        cwd: command.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // POSIX 下用独立进程组，才能在结束时连同孙进程一起收掉
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      throw new AppError(`无法启动 C++ 推理进程（${command.command}）`, 502, 'UPSTREAM_UNAVAILABLE', { cause: error });
    }

    this.child = child;
    this.lastExit = null;
    this.outputBuffer = '';
    this.ready = false;

    const startup: { spawnError: Error | null } = { spawnError: null };
    child.on('error', (error: Error) => {
      startup.spawnError = error;
      logger.error({ err: error }, 'C++ 推理进程启动失败');
    });
    child.stdout?.on('data', (chunk: Buffer) => this.appendOutput(chunk));
    child.stderr?.on('data', (chunk: Buffer) => this.appendOutput(chunk));
    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
        this.ready = false;
      }
      this.lastExit = { code, signal };
      this.flushOutput();
      if (!this.isStopping) {
        logger.error({ code, signal }, 'C++ 推理进程退出');
      }
    });

    // 等操作系统确认进程创建成功（或失败）后再开始健康检查
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => resolve());
        child.once('error', (error: Error) => reject(error));
      });
    } catch (error) {
      this.child = null;
      throw new AppError(
        `无法启动 C++ 推理进程（${command.command}）：${error instanceof Error ? error.message : String(error)}`,
        502,
        'UPSTREAM_UNAVAILABLE',
        { cause: error },
      );
    }

    const pollIntervalMs = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const deadline = Date.now() + startupTimeoutMs;
    const exitedDuringStartup = (): AppError =>
      new AppError(
        `C++ 推理进程在启动阶段退出（${describeExit(this.lastExit)}）。请检查模型文件路径与启动参数。`,
        502,
        'UPSTREAM_UNAVAILABLE',
      );

    while (Date.now() < deadline) {
      if (startup.spawnError !== null) {
        throw new AppError(
          `无法启动 C++ 推理进程（${command.command}）：${startup.spawnError.message}`,
          502,
          'UPSTREAM_UNAVAILABLE',
          { cause: startup.spawnError },
        );
      }
      if (this.child !== child) {
        throw exitedDuringStartup();
      }

      try {
        await this.options.waitForHealth();
      } catch (error) {
        logger.debug({ reason: error instanceof Error ? error.message : String(error) }, '等待 C++ 推理进程就绪');
        await delay(pollIntervalMs);
        continue;
      }

      // 健康检查通过后确认进程仍然存活，避免把“刚启动就崩溃”误判为就绪
      if (this.child !== child || child.exitCode !== null || child.signalCode !== null) {
        throw exitedDuringStartup();
      }
      this.ready = true;
      logger.info('C++ 推理进程已就绪');
      return;
    }

    await this.stop();
    throw new AppError(`C++ 推理进程在 ${startupTimeoutMs} 毫秒内没有就绪`, 504, 'UPSTREAM_TIMEOUT');
  }

  /**
   * ace-server 先加载模型再绑定端口，端口冲突要等十几秒后才暴露；
   * 这里提前探测一次，被占用时立刻给出可操作的提示。
   */
  private async assertPortAvailable(): Promise<void> {
    const { host, port } = this.options.address;
    await new Promise<void>((resolve, reject) => {
      const probe = createServer();
      probe.once('error', (error: NodeJS.ErrnoException) => {
        const reason = error.code === 'EADDRINUSE' ? '已被其他程序占用，请修改 CPP_SERVER_PORT' : error.message;
        reject(
          new AppError(`无法启动 C++ 推理进程：监听地址 ${host}:${port} ${reason}`, 502, 'UPSTREAM_UNAVAILABLE', {
            cause: error,
          }),
        );
      });
      probe.listen(port, host, () => {
        probe.close(() => resolve());
      });
    });
  }

  private appendOutput(chunk: Buffer): void {
    this.outputBuffer += chunk.toString('utf8');
    const lines = this.outputBuffer.split('\n');
    this.outputBuffer = lines.pop() ?? '';
    for (const line of lines) {
      this.logLine(line);
    }
  }

  private flushOutput(): void {
    if (this.outputBuffer.length > 0) {
      this.logLine(this.outputBuffer);
      this.outputBuffer = '';
    }
  }

  private logLine(rawLine: string): void {
    const line = rawLine.replace(/\r$/, '').trim();
    if (line.length === 0) return;

    this.recentLines.push(line.slice(0, MAX_LOG_LINE_LENGTH));
    if (this.recentLines.length > RECENT_OUTPUT_LINES) this.recentLines.shift();
    this.options.logger.info({ source: 'ace-server' }, line.slice(0, MAX_LOG_LINE_LENGTH));
  }
}
