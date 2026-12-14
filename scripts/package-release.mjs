#!/usr/bin/env node
/**
 * 打「一键安装包」：把部署需要的内容打包成压缩包。
 *
 * 产物：
 *   release/acestep15-node-platform-<version>.tar.gz   （所有平台）
 *   release/acestep15-node-platform-<version>.zip      （Windows 用，PowerShell 打包）
 *
 * 包里包含源码、锁文件、构建产物、安装脚本与文档，不含 node_modules / 模型 / 密钥。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');
const outputDir = join(rootDir, 'release');

/** 需要打包的目录与文件 */
const INCLUDE_DIRS = ['server', 'web', 'scripts', 'docs', 'patches', 'config'];
const INCLUDE_FILES = [
  'package.json',
  'package-lock.json',
  '.env.example',
  '.gitignore',
  '.gitattributes',
  'README.md',
  'LICENSE',
];

/** 打包时跳过的内容 */
const EXCLUDE = [
  'node_modules',
  'dist',
  'coverage',
  'data',
  '.acestep-cpp',
  '.acestep-py',
  '__pycache__',
  '.test-tmp-',
  'release',
];

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: 'inherit', cwd: rootDir, ...options });
}

function has(command) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [command], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function main() {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const name = `acestep15-node-platform-${pkg.version}`;
  const stagingDir = join(outputDir, name);

  rmSync(stagingDir, { recursive: true, force: true });
  mkdirSync(stagingDir, { recursive: true });

  for (const dir of INCLUDE_DIRS) {
    const source = join(rootDir, dir);
    if (!existsSync(source)) continue;
    cpSync(source, join(stagingDir, dir), {
      recursive: true,
      filter: (from) => {
        // Windows 上路径是反斜杠，统一成正斜杠再判断
        const normalized = from.replace(/\\/g, '/');
        return !EXCLUDE.some((skip) => normalized.includes(`/${skip}`) || normalized.endsWith(`/${skip}`));
      },
    });
  }

  for (const file of INCLUDE_FILES) {
    const source = join(rootDir, file);
    if (existsSync(source)) cpSync(source, join(stagingDir, file));
  }

  // 包里的安装脚本要能直接执行
  for (const script of ['install.sh']) {
    const path = join(stagingDir, 'scripts', script);
    if (existsSync(path)) {
      try {
        run('chmod', ['+x', path]);
      } catch {
        // Windows 上没有 chmod，忽略
      }
    }
  }

  const readme = [
    `# ${name}`,
    '',
    'ACE-Step 1.5 Node.js 平台的一键安装包。',
    '',
    '## 一条命令装完（含推理服务）',
    '',
    '```bash',
    '# Linux / macOS',
    './scripts/install.sh --port 3001 --backend python --python-port 8001 --setup-backend',
    '',
    '# Windows',
    'powershell -ExecutionPolicy ByPass -File scripts\\install.ps1 -Port 3001 -Backend python -PythonPort 8001 -SetupBackend',
    '```',
    '',
    '这条命令会走完整条链路：',
    '',
    '1. 检查 Node.js ≥ 22.12',
    '2. `npm ci` 装平台依赖',
    '3. 生成 `.env`（端口、托管模式、uv 路径）',
    '4. `npm run build` 构建网关与界面',
    '5. 装 **portable Python** 到 `.acestep-py/python`（机器上不用预装 Python）',
    '6. `uv sync` 装推理依赖（约 8 GB）',
    '7. 下载模型到 `.acestep-py/ACE-Step-1.5/checkpoints`（约 11 GB）',
    '8. 启动平台，托管模式自动拉起 `acestep-api`',
    '',
    '装完打开 http://127.0.0.1:3001 就能用。',
    '**不需要装 CUDA Toolkit**，只要机器上有 NVIDIA 驱动（CUDA 运行时由 PyTorch 的 wheel 自带）。',
    '',
    '## 只装平台（推理服务另外准备）',
    '',
    '```bash',
    '# Linux / macOS',
    './scripts/install.sh --port 3001 --backend cpp',
    '',
    '# Windows',
    'powershell -ExecutionPolicy ByPass -File scripts\\install.ps1 -Port 3001 -Backend cpp',
    '```',
    '',
    '安装脚本会：检查 Node.js → npm ci → 生成 .env（端口可配）→ 构建 → 启动平台。',
    '完整说明见 docs/DEPLOY.md。',
    '',
  ].join('\n');
  writeFileSync(join(stagingDir, 'INSTALL.md'), readme, 'utf8');

  const tarball = join(outputDir, `${name}.tar.gz`);
  const zipball = join(outputDir, `${name}.zip`);

  rmSync(tarball, { force: true });
  rmSync(zipball, { force: true });

  run('tar', ['-czf', tarball, '-C', outputDir, name]);
  console.log(`已生成 ${tarball}`);

  if (process.platform === 'win32') {
    run('powershell', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${join(outputDir, name)}' -DestinationPath '${zipball}' -Force`,
    ]);
    console.log(`已生成 ${zipball}`);
  } else if (has('zip')) {
    run('zip', ['-qr', zipball, name], { cwd: outputDir });
    console.log(`已生成 ${zipball}`);
  } else {
    console.log('（系统没有 zip 命令，只生成 tar.gz）');
  }

  rmSync(stagingDir, { recursive: true, force: true });
  console.log('打包完成');
}

main();
