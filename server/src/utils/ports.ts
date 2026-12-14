import { createServer } from 'node:net';

/** 端口是否空闲（能监听就说明没人用） */
export function isPortFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

/**
 * 找一个空闲端口：从 startPort 开始往上找。
 * 平台托管推理服务时用它避开已经被别的服务占用的端口。
 */
export async function findFreePort(startPort: number, host = '127.0.0.1', attempts = 100): Promise<number> {
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = startPort + offset;
    if (port > 65_535) break;
    if (await isPortFree(port, host)) return port;
  }
  throw new Error(`从 ${startPort} 开始找不到空闲端口`);
}
