import pino, { type DestinationStream, type Logger } from 'pino';
import type { LogLevel } from './config.js';

/** 创建结构化日志器，敏感请求头（鉴权、Cookie）自动脱敏 */
export function createLogger(level: LogLevel, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      base: { service: 'acestep15-node-platform' },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          'headers.authorization',
          'headers.cookie',
          'authorization',
        ],
        censor: '[已隐藏]',
      },
    },
    destination,
  );
}
