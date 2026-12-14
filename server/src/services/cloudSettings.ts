import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Logger } from 'pino';
import { z } from 'zod';

/** 云端大模型的完整配置（包含密钥，只在服务端使用） */
export interface CloudLlmSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  timeoutMs: number;
}

/** 给界面看的配置：不含明文密钥 */
export interface CloudSettingsView {
  /** 是否已经配置了密钥 */
  configured: boolean;
  baseUrl: string;
  model: string;
  temperature: number;
  timeoutMs: number;
  /** 密钥的掩码形式，例如 sk-ab…wxyz */
  maskedKey: string;
  /** 配置来源：界面保存或环境变量 */
  source: 'env' | 'ui';
  /** 配置文件路径，方便用户知道去哪里改 */
  filePath: string;
}

const settingsFileSchema = z.looseObject({
  baseUrl: z.string().min(1),
  apiKey: z.string(),
  model: z.string().min(1),
  temperature: z.number().min(0).max(2),
  timeoutMs: z.number().int().min(1000).max(600_000),
});

export interface CloudSettingsStoreOptions {
  /** 配置文件的完整路径 */
  filePath: string;
  /** 环境变量里的默认值，界面没有保存配置时使用 */
  defaults: CloudLlmSettings;
  logger: Logger;
}

/** 密钥掩码：只保留首尾各 4 位 */
export function maskApiKey(apiKey: string): string {
  if (apiKey.length === 0) return '';
  if (apiKey.length <= 10) return `${apiKey.slice(0, 2)}****`;
  return `${apiKey.slice(0, 4)}…${apiKey.slice(-4)}`;
}

/**
 * 云端模型设置的存储：界面保存的配置写在 data 目录下的 JSON 文件里，
 * 优先级高于环境变量；删除该文件即可回到环境变量的配置。
 */
export class CloudSettingsStore {
  private readonly filePath: string;
  private readonly defaults: CloudLlmSettings;
  private readonly logger: Logger;
  /** 界面保存的配置；为 null 表示用环境变量的默认值 */
  private override: CloudLlmSettings | null = null;

  constructor(options: CloudSettingsStoreOptions) {
    this.filePath = options.filePath;
    this.defaults = options.defaults;
    this.logger = options.logger;
  }

  /** 启动时读一次配置文件 */
  async init(): Promise<void> {
    this.override = await this.readFile();
  }

  /** 当前生效的配置：界面配置优先，其次环境变量 */
  load(): CloudLlmSettings {
    return this.override ?? this.defaults;
  }

  /** 给界面看的配置（不含明文密钥） */
  view(): CloudSettingsView {
    const settings = this.load();
    return {
      configured: settings.apiKey.length > 0,
      baseUrl: settings.baseUrl,
      model: settings.model,
      temperature: settings.temperature,
      timeoutMs: settings.timeoutMs,
      maskedKey: maskApiKey(settings.apiKey),
      source: this.override === null ? 'env' : 'ui',
      filePath: this.filePath,
    };
  }

  /** 保存界面填写的配置；apiKey 为空表示沿用原有密钥 */
  async save(patch: {
    baseUrl: string;
    apiKey: string | null;
    model: string;
    temperature: number;
    timeoutMs: number;
  }): Promise<CloudSettingsView> {
    const current = this.load();
    const apiKey = patch.apiKey === null || patch.apiKey.length === 0 ? current.apiKey : patch.apiKey;

    const settings: CloudLlmSettings = {
      baseUrl: patch.baseUrl,
      apiKey,
      model: patch.model,
      temperature: patch.temperature,
      timeoutMs: patch.timeoutMs,
    };

    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
    this.override = settings;
    this.logger.info({ model: settings.model, baseUrl: settings.baseUrl }, '已保存云端模型配置');
    return this.view();
  }

  /** 删除界面配置，回到环境变量的默认值 */
  async clear(): Promise<CloudSettingsView> {
    await rm(this.filePath, { force: true });
    this.override = null;
    this.logger.info('已清除界面保存的云端模型配置，回到环境变量配置');
    return this.view();
  }

  private async readFile(): Promise<CloudLlmSettings | null> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = settingsFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        this.logger.warn({ issues: parsed.error.issues.slice(0, 3) }, '云端模型配置文件格式不对，已忽略');
        return null;
      }
      return parsed.data;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger.warn({ err: error }, '读取云端模型配置失败，已忽略');
      }
      return null;
    }
  }
}
