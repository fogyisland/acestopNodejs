import type { Logger } from 'pino';
import type { BackendFormatResult, InferenceBackend } from '../backends/types.js';
import type { CloudLlmClient } from '../llm/cloudLlmClient.js';
import { toAppError } from '../middleware/errorHandler.js';
import type { LyricsExpansionResult, LyricsRequest } from '../schemas/lyricsSchemas.js';
import type { FormatInputRequest } from '../schemas/taskSchemas.js';
import { expandLyricsWithRules } from './lyrics.js';
import {
  buildLyricsUserMessage,
  buildPolishUserMessage,
  parseCloudLyrics,
  POLISH_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
} from './lyricsPrompt.js';

export interface LyricsServiceDependencies {
  backend: InferenceBackend;
  /** 配置了云端模型密钥时才存在 */
  cloud: CloudLlmClient | null;
  logger: Logger;
}

/**
 * 歌词扩展的优先级：云端大模型 → 本地推理服务的语言模型 → 规则整理。
 * 任何一层失败都会自动降级，不会把错误直接抛给界面。
 */
export class LyricsService {
  private readonly backend: InferenceBackend;
  private readonly cloud: CloudLlmClient | null;
  private readonly logger: Logger;

  constructor(dependencies: LyricsServiceDependencies) {
    this.backend = dependencies.backend;
    this.cloud = dependencies.cloud;
    this.logger = dependencies.logger;
  }

  async expand(input: LyricsRequest): Promise<LyricsExpansionResult> {
    if (this.cloud !== null) {
      try {
        return await this.expandWithCloud(input);
      } catch (error) {
        const appError = toAppError(error);
        this.logger.warn({ err: error }, '云端模型歌词扩展失败，降级到本地推理');
        const fallback = await this.backend.expandLyrics(input);
        return { ...fallback, note: `云端模型不可用（${appError.message}）。${fallback.note}` };
      }
    }
    return this.backend.expandLyrics(input);
  }

  private async expandWithCloud(input: LyricsRequest): Promise<LyricsExpansionResult> {
    if (this.cloud === null) throw new Error('未配置云端模型');

    const content = await this.cloud.chat(SYSTEM_PROMPT, buildLyricsUserMessage(input), { temperature: 0.8 });
    const parsed = parseCloudLyrics(content);

    // 模型写词，规则只统一段落结构
    const tidied = expandLyricsWithRules({
      prompt: input.prompt,
      lyrics: parsed.lyrics,
      language: parsed.vocalLanguage ?? input.language,
      duration: parsed.duration ?? input.duration ?? null,
      sections: input.sections ?? null,
      style: 'polish',
    });

    return {
      lyrics: tidied.lyrics.length > 0 ? tidied.lyrics : parsed.lyrics,
      caption: parsed.caption.length > 0 ? parsed.caption : input.prompt,
      bpm: parsed.bpm ?? null,
      keyScale: parsed.keyScale ?? '',
      timeSignature: parsed.timeSignature ?? '',
      duration: parsed.duration ?? null,
      vocalLanguage: parsed.vocalLanguage ?? input.language,
      engine: 'cloud',
      note: '云端模型已重写歌词，平台再统一了段落标签与空行。',
    };
  }

  /**
   * 润色描述与歌词：优先用云端大模型，其次本地推理服务的语言模型，
   * 两者都不可用时按规则整理歌词段落。
   */
  async format(input: FormatInputRequest): Promise<BackendFormatResult> {
    if (this.cloud !== null) {
      try {
        return await this.formatWithCloud(input);
      } catch (error) {
        const appError = toAppError(error);
        this.logger.warn({ err: error }, '云端模型润色失败，降级到本地推理');
        const fallback = await this.backend.formatInput(input);
        return { ...fallback, note: `云端模型不可用（${appError.message}）。${fallback.note ?? '已用本地语言模型润色。'}` };
      }
    }
    return this.backend.formatInput(input);
  }

  private async formatWithCloud(input: FormatInputRequest): Promise<BackendFormatResult> {
    if (this.cloud === null) throw new Error('未配置云端模型');

    const content = await this.cloud.chat(POLISH_SYSTEM_PROMPT, buildPolishUserMessage(input), { temperature: 0.6 });
    const parsed = parseCloudLyrics(content);

    const tidied = expandLyricsWithRules({
      prompt: input.prompt,
      lyrics: parsed.lyrics,
      language: parsed.vocalLanguage ?? input.metadata?.language ?? '',
      duration: parsed.duration ?? input.metadata?.duration ?? null,
      sections: null,
      style: 'polish',
    });

    return {
      caption: parsed.caption.length > 0 ? parsed.caption : input.prompt,
      lyrics: tidied.lyrics.length > 0 ? tidied.lyrics : parsed.lyrics,
      bpm: parsed.bpm ?? input.metadata?.bpm ?? null,
      keyScale: parsed.keyScale ?? input.metadata?.keyScale ?? '',
      timeSignature: parsed.timeSignature ?? input.metadata?.timeSignature ?? '',
      duration: parsed.duration ?? input.metadata?.duration ?? null,
      vocalLanguage: parsed.vocalLanguage ?? input.metadata?.language ?? 'unknown',
      engine: 'cloud',
      note: '云端模型已润色描述与歌词。',
    };
  }
}
