#!/usr/bin/env node
/**
 * 开发环境启动器：同时起网关与前端，并把各端口打印出来。
 *
 * 用法：
 *   npm run dev                          # 用 .env 里的配置
 *   npm run dev -- --port 5180           # 指定前端开发服务器端口
 *   npm run dev -- --api-port 3111       # 指定平台（网关）端口
 *   npm run dev -- --backend cpp         # 指定推理后端
 *
 * 端口来源优先级：命令行参数 > 根目录 .env > 内置默认值。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 找 npm：项目里的 portable Node 优先，其次系统 PATH 里的。
 * 只装了 portable Node 的机器上，PATH 里是没有 npm 的。
 */
function resolveNpm() {
  const localDir = resolve(rootDir, '.acestep-node');
  const candidates = [
    resolve(localDir, 'npm.cmd'),
    resolve(localDir, 'bin', 'npm'),
    resolve(localDir, 'npm'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

/** 读取根目录 .env（只取需要的键） */
function readRootEnv() {
  const envPath = resolve(rootDir, '.env');
  const values = {};
  if (!existsSync(envPath)) return values;
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return values;
}

function parseArgs(argv) {
  const args = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined || !token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      args.set(key, 'true');
    } else {
      args.set(key, next);
      index += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const rootEnv = readRootEnv();

const apiPort = Number(args.get('api-port') ?? rootEnv.PORT ?? '3001');
const webPort = Number(args.get('port') ?? rootEnv.WEB_DEV_PORT ?? '5173');
const backend = args.get('backend') ?? rootEnv.INFERENCE_BACKEND ?? 'python';
const host = rootEnv.HOST ?? '127.0.0.1';

// 推理服务地址：按后端推断，方便运行时一眼看到
const inferenceAddress =
  backend === 'cpp'
    ? `http://${rootEnv.CPP_SERVER_HOST ?? '127.0.0.1'}:${rootEnv.CPP_SERVER_PORT ?? '8080'}`
    : rootEnv.ACESTEP_BASE_URL ?? 'http://127.0.0.1:8001';

const children = [];

function start(label, command, commandArgs, env) {
  const child = spawn(command, commandArgs, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env,
  });
  children.push(child);
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      process.stderr.write(`\n[dev] ${label} 退出（code ${code}）\n`);
      stopAll();
      process.exit(code);
    }
  });
}

function stopAll() {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

process.on('SIGINT', () => {
  stopAll();
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopAll();
  process.exit(0);
});

console.log('');
console.log('  ACE-Step 1.5 Node.js 平台 · 开发环境');
console.log('  ────────────────────────────────────────────');
console.log(`  前端界面      http://localhost:${webPort}`);
console.log(`  平台 API      http://${host}:${apiPort}`);
console.log(`  推理服务      ${inferenceAddress}   （后端：${backend}）`);
console.log('  ────────────────────────────────────────────');
console.log('');

const npmCommand = resolveNpm();

const serverEnv = { ...process.env, PORT: String(apiPort), INFERENCE_BACKEND: backend };
start('网关', npmCommand, ['run', 'dev', '--workspace', 'server'], serverEnv);

// 前端端口用命令行传给 Vite；strictPort 关掉，端口被占用时自动往后找
const webEnv = {
  ...process.env,
  VITE_API_TARGET: `http://${host}:${apiPort}`,
};
start('前端', npmCommand, ['run', 'dev', '--workspace', 'web', '--', '--port', String(webPort), '--strictPort', 'false'], webEnv);

// 平台起来后补一条实际地址：托管模式下推理服务的端口可能被自动调整过
void (async () => {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${host}:${apiPort}/api/health`);
      if (response.ok) {
        const health = await response.json();
        const actual = health?.upstream?.address;
        if (typeof actual === 'string' && actual !== inferenceAddress) {
          console.log(`  实际推理服务  ${actual}（端口被占用，已自动调整）\n`);
        }
        return;
      }
    } catch {
      // 平台还没起来，继续等
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
})();
