import type { ErrorRequestHandler, RequestHandler } from 'express';
import { MulterError } from 'multer';
import type { Logger } from 'pino';
import { ZodError } from 'zod';
import { AppError } from '../errors.js';
import { formatIssues } from './validate.js';

interface BodyParserError {
  type?: string;
  status?: number;
  statusCode?: number;
}

function isBodyParserError(error: unknown): error is BodyParserError {
  return typeof error === 'object' && error !== null && 'type' in error;
}

/** 把任意异常归一化为平台错误，保证每个响应都有稳定的 code 与可读 message */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof ZodError) {
    return new AppError('请求参数校验失败', 400, 'VALIDATION_ERROR', { details: formatIssues(error) });
  }

  if (error instanceof MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return AppError.payloadTooLarge(`上传文件超过大小限制${error.field ? `（${error.field}）` : ''}`);
    }
    return AppError.badRequest(`文件上传失败：${error.message}`, { field: error.field ?? null, code: error.code });
  }

  if (isBodyParserError(error)) {
    if (error.type === 'entity.parse.failed') {
      return AppError.badRequest('请求体不是合法的 JSON');
    }
    if (error.type === 'entity.too.large') {
      return AppError.payloadTooLarge('请求体超过大小限制');
    }
    if (error.type === 'encoding.unsupported') {
      return AppError.badRequest('请求体编码不受支持');
    }
  }

  return new AppError('服务器内部错误', 500, 'INTERNAL_ERROR', { cause: error });
}

export function notFoundHandler(): RequestHandler {
  return (req, _res, next) => {
    next(new AppError(`未找到接口：${req.method} ${req.originalUrl}`, 404, 'NOT_FOUND'));
  };
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    const appError = toAppError(error);

    if (res.headersSent) {
      logger.error({ err: error, url: req.originalUrl, method: req.method }, '响应头已发送，连接将被关闭');
      res.destroy();
      return;
    }

    const logContext = {
      code: appError.code,
      status: appError.statusCode,
      url: req.originalUrl,
      method: req.method,
      message: appError.message,
    };
    if (appError.statusCode >= 500) {
      logger.error({ ...logContext, err: error }, '请求处理失败');
    } else {
      logger.warn(logContext, '请求被拒绝');
    }

    res.status(appError.statusCode).json({
      error: {
        code: appError.code,
        message: appError.message,
        details: appError.details ?? null,
      },
    });
  };
}
