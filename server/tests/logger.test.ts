import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';

function createCapturingLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  return { logger: createLogger('info', destination), output: () => lines.join('') };
}

describe('createLogger', () => {
  it('日志中不包含 Cookie、鉴权头和 Set-Cookie', () => {
    const { logger, output } = createCapturingLogger();

    logger.info(
      {
        req: { method: 'GET', url: '/api/tasks', headers: { cookie: 'session=secret-value', authorization: 'Bearer token-value' } },
        res: { statusCode: 200, headers: { 'set-cookie': ['sid=another-secret'] } },
      },
      'request completed',
    );

    const text = output();
    expect(text).toContain('request completed');
    expect(text).toContain('/api/tasks');
    expect(text).not.toContain('secret-value');
    expect(text).not.toContain('token-value');
    expect(text).not.toContain('another-secret');
    expect(text).toContain('[已隐藏]');
  });

  it('普通字段原样输出', () => {
    const { logger, output } = createCapturingLogger();
    logger.warn({ reason: '推理服务暂时不可用' }, '启动探测失败');
    expect(output()).toContain('推理服务暂时不可用');
  });
});
