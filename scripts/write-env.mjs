#!/usr/bin/env node
/**
 * 按命令行参数生成或更新 .env。
 *
 * 已有 .env 时只覆盖传入的键，其余内容原样保留；没有 .env 时用模板创建。
 * 安装脚本和部署工具共用这个逻辑，保证端口等参数只有一处来源。
 *
 * 注意：输出文件用 --out 指定，不能叫 --env-file，那是 Node 自带的选项。
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** 解析 --key value 形式的参数 */
function parseArgs(argv) {
  const args = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token?.startsWith('--')) continue;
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

/** 按 key=value 解析模板里的键值对 */
function parseEnv(content) {
  const values = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    values.set(line.slice(0, separator).trim(), line.slice(separator + 1));
  }
  return values;
}

/** 把键值对写回 .env，保留注释与原有排版 */
function writeEnv(content, overrides) {
  const lines = content.split(/\r?\n/);
  const written = new Set();

  const updated = lines.map((rawLine) => {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) return rawLine;
    const separator = line.indexOf('=');
    if (separator <= 0) return rawLine;
    const key = line.slice(0, separator).trim();
    if (!overrides.has(key)) return rawLine;
    written.add(key);
    return `${key}=${overrides.get(key)}`;
  });

  const missing = [...overrides.keys()].filter((key) => !written.has(key));
  if (missing.length > 0) {
    updated.push('', '# 由安装脚本写入');
    for (const key of missing) {
      updated.push(`${key}=${overrides.get(key)}`);
    }
  }

  return `${updated.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const envFile = resolve(args.get('out') ?? '.env');
  const template = resolve(args.get('template') ?? '.env.example');

  const overrides = new Map();
  const put = (key, value) => {
    if (value !== undefined && value !== '') overrides.set(key, value);
  };

  put('PORT', args.get('port'));
  put('HOST', args.get('host'));
  put('INFERENCE_BACKEND', args.get('backend'));
  put('CPP_SERVER_PORT', args.get('cpp-port'));
  put('ACESTEP_BASE_URL', args.get('python-port') ? `http://127.0.0.1:${args.get('python-port')}` : undefined);
  put('DATA_DIR', args.get('data-dir'));
  // 托管模式：平台自己拉起 acestep-api，装好后一条命令就能整套跑起来
  put('PYTHON_MANAGED', args.get('python-managed'));
  // 用 uv 的绝对路径，服务启动时不依赖 PATH 里有没有 uv
  put('PYTHON_COMMAND', args.get('python-command'));

  if (!existsSync(envFile)) {
    if (!existsSync(template)) {
      console.error(`找不到配置模板：${template}`);
      process.exit(1);
    }
    copyFileSync(template, envFile);
    console.log(`已根据模板创建 ${envFile}`);
  }

  const content = readFileSync(envFile, 'utf8');
  const merged = writeEnv(content, overrides);
  writeFileSync(envFile, merged, 'utf8');

  const applied = [...overrides.entries()].map(([key, value]) => `${key}=${value}`).join('  ');
  console.log(`已写入 ${envFile}：${applied || '（无改动）'}`);

  // 顺手校验一下端口是不是数字，避免写进去一个非法值
  const parsed = parseEnv(merged);
  for (const key of ['PORT', 'CPP_SERVER_PORT']) {
    const value = parsed.get(key);
    if (value !== undefined && !/^\d+$/.test(value)) {
      console.error(`配置里的 ${key}=${value} 不是合法端口`);
      process.exit(1);
    }
  }
}

main();
