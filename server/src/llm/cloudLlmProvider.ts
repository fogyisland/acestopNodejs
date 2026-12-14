import type { Logger } from 'pino';
import type { CloudSettingsStore } from '../services/cloudSettings.js';
import { CloudLlmClient } from './cloudLlmClient.js';

export interface CloudLlmProviderOptions {
  store: CloudSettingsStore;
  logger: Logger;
}

/**
 * 云端模型客户端的提供者。
 *
 * 设置可以在运行时通过界面修改，所以每次取客户端时都读一次当前配置，
 * 配置没变就复用同一个客户端。
 */
export class CloudLlmProvider {
  private readonly store: CloudSettingsStore;
  private readonly logger: Logger;
  private cachedKey: string | null = null;
  private cachedClient: CloudLlmClient | null = null;

  constructor(options: CloudLlmProviderOptions) {
    this.store = options.store;
    this.logger = options.logger;
  }

  /** 当前客户端；没有配置密钥时返回 null */
  client(): CloudLlmClient | null {
    const settings = this.store.load();
    if (settings.apiKey.length === 0) return null;

    const fingerprint = [settings.baseUrl, settings.apiKey, settings.model, settings.temperature, settings.timeoutMs].join('|');
    if (this.cachedClient !== null && this.cachedKey === fingerprint) {
      return this.cachedClient;
    }

    this.cachedClient = new CloudLlmClient({
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      temperature: settings.temperature,
      timeoutMs: settings.timeoutMs,
      logger: this.logger,
    });
    this.cachedKey = fingerprint;
    return this.cachedClient;
  }
}
