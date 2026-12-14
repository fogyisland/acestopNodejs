export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'UNSUPPORTED_BACKEND'
  | 'UPSTREAM_ERROR'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UPSTREAM_TIMEOUT'
  | 'PYTHON_WORKDIR_MISSING'
  | 'INTERNAL_ERROR';

export interface AppErrorOptions {
  details?: unknown;
  cause?: unknown;
}

export interface UpstreamUnavailableOptions {
  serviceLabel?: string;
  hint?: string;
}

/** 平台统一错误类型：携带 HTTP 状态码、稳定错误码与可选详情 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(message: string, statusCode: number, code: ErrorCode, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = options.details ?? null;
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError(message, 400, 'VALIDATION_ERROR', { details });
  }

  static notFound(message: string): AppError {
    return new AppError(message, 404, 'NOT_FOUND');
  }

  static payloadTooLarge(message: string): AppError {
    return new AppError(message, 413, 'PAYLOAD_TOO_LARGE');
  }

  static unsupportedMediaType(message: string): AppError {
    return new AppError(message, 415, 'UNSUPPORTED_MEDIA_TYPE');
  }

  static upstreamUnavailable(baseUrl: string, cause: unknown, options: UpstreamUnavailableOptions = {}): AppError {
    const serviceLabel = options.serviceLabel ?? 'ACE-Step 推理服务';
    const hint = options.hint ?? '请确认已启动 acestep-api，并检查 ACESTEP_BASE_URL 配置。';
    return new AppError(`无法连接 ${serviceLabel}（${baseUrl}）。${hint}`, 502, 'UPSTREAM_UNAVAILABLE', { cause });
  }
}
