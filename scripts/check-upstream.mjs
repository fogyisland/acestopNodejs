// 检查推理服务是否可达，并打印关键状态。
// 用法：npm run check:upstream
// 后端由 INFERENCE_BACKEND 决定：python = acestep-api，cpp = ace-server。
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readEnvFile(filePath) {
  const values = {};
  let content;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return values;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const separatorIndex = line.indexOf('=');
    if (separatorIndex <= 0) continue;
    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

const fileEnv = readEnvFile(join(projectRoot, '.env'));
const read = (name, fallback) => process.env[name] ?? fileEnv[name] ?? fallback;

const backend = read('INFERENCE_BACKEND', 'python');
const timeoutMs = 8000;

function describePipeline(status) {
  if (status === 'ok') return '已加载';
  if (status === 'sleeping') return '已休眠（下次请求时加载）';
  return '未配置';
}

async function fetchJson(url, headers = {}) {
  let response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    console.error(`无法连接推理服务：${error instanceof Error ? error.message : String(error)}`);
    if (backend === 'cpp') {
      console.error('请确认 ace-server 已启动，并检查 CPP_SERVER_HOST / CPP_SERVER_PORT。');
      console.error('部署步骤见 docs/DEPLOY_ACESTEP_CPP.md。');
    } else {
      console.error('请确认已启动 acestep-api（uv run --no-sync acestep-api 或 start_api_server.bat）。');
      console.error('部署步骤见 docs/DEPLOY_ACESTEP.md。');
    }
    process.exit(1);
  }

  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    console.error(`推理服务返回了非 JSON 响应（HTTP ${response.status}）`, error);
    process.exit(1);
  }
  return { response, payload };
}

if (backend === 'cpp') {
  const host = read('CPP_SERVER_HOST', '127.0.0.1');
  const port = read('CPP_SERVER_PORT', '8080');
  const baseUrl = `http://${host}:${port}`;
  console.log(`推理后端：C++（ace-server），地址：${baseUrl}`);

  const health = await fetchJson(`${baseUrl}/health`);
  if (!health.response.ok || health.payload?.status !== 'ok') {
    console.error(`推理服务状态异常（HTTP ${health.response.status}）：${JSON.stringify(health.payload)}`);
    process.exit(1);
  }

  const props = await fetchJson(`${baseUrl}/props`);
  const status = props.payload?.status ?? {};
  const cli = props.payload?.cli ?? {};
  console.log('推理服务在线');
  console.log(`  合成管线：${describePipeline(status.synth)}，模型 ${cli.dit ?? '未配置'}`);
  console.log(`  语言模型：${describePipeline(status.lm)}${cli.lm ? `，模型 ${cli.lm}` : ''}`);
  console.log(`  最大批量：${cli.max_batch ?? 1}`);
  console.log('平台可以连接推理服务。');
} else {
  const baseUrl = read('ACESTEP_BASE_URL', 'http://127.0.0.1:8001').replace(/\/+$/, '');
  const apiKey = read('ACESTEP_API_KEY', '');
  console.log(`推理后端：Python（acestep-api），地址：${baseUrl}`);

  const health = await fetchJson(`${baseUrl}/health`);
  if (!health.response.ok || health.payload?.data?.status !== 'ok') {
    console.error(`推理服务状态异常（HTTP ${health.response.status}）：${JSON.stringify(health.payload)}`);
    process.exit(1);
  }

  const data = health.payload.data;
  console.log('推理服务在线');
  console.log(`  DiT 模型：${data.loaded_model ?? '未加载'}`);
  console.log(`  语言模型：${data.loaded_lm_model ?? (data.llm_initialized ? '已加载' : '未加载')}`);

  if (apiKey.length > 0) {
    const stats = await fetchJson(`${baseUrl}/v1/stats`, { Authorization: `Bearer ${apiKey}` });
    if (stats.response.status === 401 || stats.response.status === 403) {
      console.error('API Key 校验失败：请确认 .env 中的 ACESTEP_API_KEY 与推理服务一致。');
      process.exit(1);
    }
    if (!stats.response.ok) {
      console.error(`读取统计信息失败（HTTP ${stats.response.status}）`);
      process.exit(1);
    }
    console.log(`  队列：${stats.payload.data.queue_size}/${stats.payload.data.queue_maxsize}，平均耗时 ${stats.payload.data.avg_job_seconds} 秒`);
  }

  console.log('平台可以连接推理服务。');
}
