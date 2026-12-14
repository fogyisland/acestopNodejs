import { AppError } from '../../errors.js';

const BOUNDARY_PATTERN = /boundary=(?:"([^"]+)"|([^;\s]+))/i;

/**
 * 解析 ace-server 批量合成返回的 multipart/mixed 响应。
 * 每部分的结构是：分隔符行 + Content-Type 头 + 空行 + 原始音频字节。
 */
export function parseMultipartMixed(body: Buffer, contentType: string): Buffer[] {
  const match = BOUNDARY_PATTERN.exec(contentType);
  const boundary = match?.[1] ?? match?.[2];
  if (boundary === undefined) {
    throw new AppError('C++ 推理服务返回的批量结果缺少 boundary', 502, 'UPSTREAM_ERROR');
  }

  const delimiter = Buffer.from(`--${boundary}`, 'utf8');
  const parts: Buffer[] = [];
  let cursor = body.indexOf(delimiter);

  while (cursor !== -1) {
    const partStart = cursor + delimiter.length;
    // 结束标记 "--boundary--"
    if (body.subarray(partStart, partStart + 2).toString('latin1') === '--') break;

    const next = body.indexOf(delimiter, partStart);
    if (next === -1) break;

    let part = body.subarray(partStart, next);
    // 去掉分隔符前的一个 CRLF
    if (part.length >= 2 && part[part.length - 2] === 0x0d && part[part.length - 1] === 0x0a) {
      part = part.subarray(0, part.length - 2);
    }

    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      parts.push(part.subarray(headerEnd + 4));
    }
    cursor = next;
  }

  return parts;
}
