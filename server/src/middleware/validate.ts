import type { z } from 'zod';
import { AppError } from '../errors.js';

export interface ValidationIssue {
  path: string;
  message: string;
}

export function formatIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.') || '(根)',
    message: issue.message,
  }));
}

/** 用 zod 校验任意输入，失败时抛出统一的 400 错误（顶层消息附带第一条具体原因） */
export function parseWith<T extends z.ZodType>(
  schema: T,
  value: unknown,
  message = '请求参数校验失败',
): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const details = formatIssues(result.error);
    const firstIssue = details[0];
    throw new AppError(firstIssue ? `${message}：${firstIssue.message}` : message, 400, 'VALIDATION_ERROR', {
      details,
    });
  }
  return result.data;
}

/** 校验请求体必须是对象（JSON 或表单），再交给 schema */
export function parseBody<T extends z.ZodType>(
  schema: T,
  body: unknown,
  message = '请求参数校验失败',
): z.output<T> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw AppError.badRequest('请求体必须是 JSON 对象或表单');
  }
  return parseWith(schema, body, message);
}
