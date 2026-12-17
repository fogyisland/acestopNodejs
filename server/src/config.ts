import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));

/** 仓库根目录（server/src 与 server/dist 的上两级），用于解析相对路径与定位 .env */
export const projectRoot = resolve(moduleDirectory, '..', '..');

dotenv.config({ path: resolve(projectRoot, '.env'), quiet: true });

const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
const nodeEnvironments = ['development', 'test', 'production'] as const;
const inferenceBackends = ['python', 'cpp'] as const;

/** 空字符串视为“未设置”，让默认值生效 */
function emptyToUndefined(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

const optionalText = (maxLength: number) =>
  z.preprocess(emptyToUndefined, z.string().min(1).max(maxLength).optional());
const optionalInteger = (min: number, max: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).optional());
const optionalBoolean = (defaultValue: boolean) =>
  z.preprocess(emptyToUndefined, z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1').default(defaultValue));

const envSchema = z
  .object({
    NODE_ENV: z.preprocess(emptyToUndefined, z.enum(nodeEnvironments).default('development')),
    HOST: z.preprocess(emptyToUndefined, z.string().min(1).default('127.0.0.1')),
    PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(65_535).default(3001)),
    ACESTEP_BASE_URL: z.preprocess(emptyToUndefined, z.url().default('http://127.0.0.1:8001')),
    ACESTEP_API_KEY: z.string().default(''),
    ACESTEP_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(1_800_000).default(120_000)),
    ACESTEP_AUDIO_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1000).max(3_600_000).default(600_000),
    ),
    DATA_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default('data')),
    HISTORY_LIMIT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(10_000).default(500)),
    MAX_UPLOAD_MB: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(1024).default(200)),
    CORS_ORIGINS: z.string().default(''),
    LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(logLevels).default('info')),
    WEB_DIST_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default('web/dist')),

    // 推理后端：python = 官方 acestep-api；cpp = C++/GGML 的 ace-server
    INFERENCE_BACKEND: z.preprocess(emptyToUndefined, z.enum(inferenceBackends).default('python')),
    CPP_SERVER_BIN: optionalText(1024),
    CPP_SERVER_HOST: z.preprocess(emptyToUndefined, z.string().min(1).default('127.0.0.1')),
    CPP_SERVER_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65_535).default(8080)),
    CPP_MODEL_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default('models')),
    CPP_LM_MODEL: optionalText(1024),
    CPP_LM_MAX_SEQ: optionalInteger(256, 1_000_000),
    CPP_EMBEDDING_MODEL: optionalText(1024),
    CPP_DIT_MODEL: optionalText(1024),
    CPP_VAE_MODEL: optionalText(1024),
    CPP_MAX_BATCH: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(9).default(2)),
    CPP_MP3_BITRATE: z.preprocess(emptyToUndefined, z.coerce.number().int().min(32).max(320).default(128)),
    CPP_SLEEP_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(0).max(86_400).default(0)),
    CPP_VAE_CHUNK: optionalInteger(1, 100_000),
    CPP_VAE_OVERLAP: optionalInteger(0, 100_000),
    CPP_EXTRA_ARGS: z.string().default(''),
    CPP_AUTO_START: optionalBoolean(true),
    CPP_STARTUP_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1000).max(3_600_000).default(600_000),
    ),
    CPP_REQUEST_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1000).max(3_600_000).default(1_800_000),
    ),
    CPP_QUEUE_MAXSIZE: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(100).default(8)),

    // Python 推理服务的进程托管：开启后平台自己拉起 acestep-api，
    // 切换到 C++ 后端时会把进程停掉，避免两个后端同时占用显存。
    PYTHON_MANAGED: optionalBoolean(false),
    PYTHON_COMMAND: z.preprocess(emptyToUndefined, z.string().min(1).default('uv')),
    PYTHON_ARGS: z.preprocess(emptyToUndefined, z.string().default('run --no-sync acestep-api')),
    PYTHON_WORKDIR: z.preprocess(emptyToUndefined, z.string().min(1).default('.acestep-py/ACE-Step-1.5')),
    // 托管启动时给 uv 用的目录：装依赖时用的就是它，离线机器上 uv 也不需要再去默认缓存目录找包
    PYTHON_UV_CACHE_DIR: z.preprocess(emptyToUndefined, z.string().default('.acestep-py/uv-cache')),
    // uv 托管 Python 的安装目录（项目内的 portable Python）
    PYTHON_UV_PYTHON_INSTALL_DIR: z.preprocess(emptyToUndefined, z.string().default('.acestep-py/python')),
    // 只用 uv 托管的 Python：系统里装没装 Python 都不影响，也保证虚拟环境不被系统 Python 换掉
    PYTHON_UV_PREFERENCE: z.preprocess(emptyToUndefined, z.string().default('only-managed')),
    PYTHON_READY_TIMEOUT_MS: z.preprocess(
      emptyToUndefined,
      z.coerce.number().int().min(1000).max(3_600_000).default(600_000),
    ),

    // 云端大模型（OpenAI 兼容接口），用于歌词扩展
    CLOUD_LLM_BASE_URL: z.preprocess(emptyToUndefined, z.string().min(1).default('https://api.openai.com/v1')),
    CLOUD_LLM_API_KEY: z.string().default(''),
    CLOUD_LLM_MODEL: z.preprocess(emptyToUndefined, z.string().min(1).default('gpt-4o-mini')),
    CLOUD_LLM_TEMPERATURE: z.preprocess(emptyToUndefined, z.coerce.number().min(0).max(2).default(0.8)),
    CLOUD_LLM_TIMEOUT_MS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1000).max(600_000).default(60_000)),
  })
  .superRefine((env, context) => {
    if (env.INFERENCE_BACKEND !== 'cpp' || !env.CPP_AUTO_START) return;

    if (env.CPP_SERVER_BIN === undefined) {
      context.addIssue({ code: 'custom', path: ['CPP_SERVER_BIN'], message: '自动拉起 C++ 推理进程时必须指定可执行文件路径' });
    }

    const synthModels = [env.CPP_EMBEDDING_MODEL, env.CPP_DIT_MODEL, env.CPP_VAE_MODEL];
    const providedCount = synthModels.filter((model) => model !== undefined).length;
    if (providedCount > 0 && providedCount < 3) {
      context.addIssue({
        code: 'custom',
        path: ['CPP_DIT_MODEL'],
        message: '合成管线需要同时指定 CPP_EMBEDDING_MODEL、CPP_DIT_MODEL、CPP_VAE_MODEL',
      });
    }
    if (providedCount === 0 && env.CPP_LM_MODEL === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['CPP_DIT_MODEL'],
        message: '至少需要配置合成管线（三个模型）或语言模型中的一组',
      });
    }
  });

export type LogLevel = (typeof logLevels)[number];
export type NodeEnvironment = (typeof nodeEnvironments)[number];
export type InferenceBackendKind = (typeof inferenceBackends)[number];

export interface AceStepConnectionConfig {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  audioTimeoutMs: number;
}

export interface CppBackendConfig {
  baseUrl: string;
  autoStart: boolean;
  serverBin: string | null;
  host: string;
  port: number;
  lmModel: string | null;
  lmMaxSeq: number | null;
  embeddingModel: string | null;
  ditModel: string | null;
  vaeModel: string | null;
  maxBatch: number;
  mp3Bitrate: number;
  sleepSeconds: number;
  vaeChunk: number | null;
  vaeOverlap: number | null;
  extraArgs: string[];
  startupTimeoutMs: number;
  requestTimeoutMs: number;
  queueMaxSize: number;
}

export interface CloudLlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  timeoutMs: number;
}

/** Python 推理服务的进程托管配置 */
export interface PythonManagedConfig {
  /** 是否由平台拉起 / 停止 acestep-api */
  managed: boolean;
  command: string;
  args: string[];
  workDir: string;
  readyTimeoutMs: number;
  /** 托管启动时传给 uv 的环境：全部指向项目内，不碰系统 Python */
  uv: {
    /** 依赖缓存目录 */
    cacheDir: string;
    /** uv 托管 Python 的安装目录 */
    pythonInstallDir: string;
    /** Python 来源偏好：only-managed = 只用 uv 托管的 Python */
    preference: string;
  };
}

export interface AppConfig {
  nodeEnv: NodeEnvironment;
  host: string;
  port: number;
  acestep: AceStepConnectionConfig;
  inference: { backend: InferenceBackendKind };
  cpp: CppBackendConfig;
  pythonManaged: PythonManagedConfig;
  cloud: CloudLlmConfig;
  dataDir: string;
  historyLimit: number;
  maxUploadBytes: number;
  corsOrigins: string[];
  logLevel: LogLevel;
  webDistDir: string;
}

function resolveFromRoot(value: string): string {
  return isAbsolute(value) ? value : resolve(projectRoot, value);
}

/**
 * 读取并校验环境变量。
 * 配置无效时抛出带明确原因的错误，由入口文件负责打印并退出。
 */
export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(environment);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(根)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`环境变量配置无效：${details}`);
  }

  const env = parsed.data;
  const modelDir = resolveFromRoot(env.CPP_MODEL_DIR);
  const resolveModel = (model: string | undefined): string | null =>
    model === undefined ? null : isAbsolute(model) ? model : join(modelDir, model);

  return {
    nodeEnv: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    acestep: {
      baseUrl: env.ACESTEP_BASE_URL.replace(/\/+$/, ''),
      apiKey: env.ACESTEP_API_KEY,
      timeoutMs: env.ACESTEP_TIMEOUT_MS,
      audioTimeoutMs: env.ACESTEP_AUDIO_TIMEOUT_MS,
    },
    inference: { backend: env.INFERENCE_BACKEND },
    cpp: {
      baseUrl: `http://${env.CPP_SERVER_HOST}:${env.CPP_SERVER_PORT}`,
      autoStart: env.CPP_AUTO_START,
      serverBin: env.CPP_SERVER_BIN === undefined ? null : resolveFromRoot(env.CPP_SERVER_BIN),
      host: env.CPP_SERVER_HOST,
      port: env.CPP_SERVER_PORT,
      lmModel: resolveModel(env.CPP_LM_MODEL),
      lmMaxSeq: env.CPP_LM_MAX_SEQ ?? null,
      embeddingModel: resolveModel(env.CPP_EMBEDDING_MODEL),
      ditModel: resolveModel(env.CPP_DIT_MODEL),
      vaeModel: resolveModel(env.CPP_VAE_MODEL),
      maxBatch: env.CPP_MAX_BATCH,
      mp3Bitrate: env.CPP_MP3_BITRATE,
      sleepSeconds: env.CPP_SLEEP_SECONDS,
      vaeChunk: env.CPP_VAE_CHUNK ?? null,
      vaeOverlap: env.CPP_VAE_OVERLAP ?? null,
      extraArgs: env.CPP_EXTRA_ARGS.split(/\s+/).filter((argument) => argument.length > 0),
      startupTimeoutMs: env.CPP_STARTUP_TIMEOUT_MS,
      requestTimeoutMs: env.CPP_REQUEST_TIMEOUT_MS,
      queueMaxSize: env.CPP_QUEUE_MAXSIZE,
    },
    pythonManaged: {
      managed: env.PYTHON_MANAGED,
      command: env.PYTHON_COMMAND,
      args: env.PYTHON_ARGS.split(/\s+/).filter((argument) => argument.length > 0),
      workDir: resolveFromRoot(env.PYTHON_WORKDIR),
      readyTimeoutMs: env.PYTHON_READY_TIMEOUT_MS,
      uv: {
        cacheDir: env.PYTHON_UV_CACHE_DIR ? resolveFromRoot(env.PYTHON_UV_CACHE_DIR) : '',
        pythonInstallDir: env.PYTHON_UV_PYTHON_INSTALL_DIR ? resolveFromRoot(env.PYTHON_UV_PYTHON_INSTALL_DIR) : '',
        preference: env.PYTHON_UV_PREFERENCE,
      },
    },
    cloud: {
      baseUrl: env.CLOUD_LLM_BASE_URL,
      apiKey: env.CLOUD_LLM_API_KEY,
      model: env.CLOUD_LLM_MODEL,
      temperature: env.CLOUD_LLM_TEMPERATURE,
      timeoutMs: env.CLOUD_LLM_TIMEOUT_MS,
    },
    dataDir: resolveFromRoot(env.DATA_DIR),
    historyLimit: env.HISTORY_LIMIT,
    maxUploadBytes: env.MAX_UPLOAD_MB * 1024 * 1024,
    corsOrigins: env.CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
    logLevel: env.LOG_LEVEL,
    webDistDir: resolveFromRoot(env.WEB_DIST_DIR),
  };
}
