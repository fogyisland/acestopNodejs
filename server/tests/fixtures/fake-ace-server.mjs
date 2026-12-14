// 模拟 ace-server 可执行文件，供进程管理测试使用：
// 只解析 --port、--exit-after 与 --crash-on-synth，其余启动参数一律忽略（真实 ace-server 的参数）。
import { createServer } from 'node:http';

const args = process.argv.slice(2);

function readOption(name) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : undefined;
}

const port = Number(readOption('--port') ?? 8080);
const exitAfterMs = Number(readOption('--exit-after') ?? 0);
const crashOnSynth = args.includes('--crash-on-synth');

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

const server = createServer((req, res) => {
  process.stderr.write(`[Fake] ${req.method} ${req.url}\n`);
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const path = new URL(req.url, 'http://acestep.local').pathname;

    if (path === '/health') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }
    if (path === '/props') {
      sendJson(res, 200, {
        status: { lm: 'ok', synth: 'ok' },
        cli: { lm: 'lm.gguf', embedding: 'emb.gguf', dit: 'dit.gguf', vae: 'vae.gguf', max_batch: 1 },
      });
      return;
    }
    if (path === '/lm') {
      sendJson(res, 200, [{ caption: 'c', lyrics: 'l', audio_codes: '1', seed: 1 }]);
      return;
    }
    if (path === '/synth') {
      if (crashOnSynth) {
        process.stderr.write('[Fake] FATAL: simulated out of device memory\n');
        process.exit(5);
      }
      res.setHeader('Content-Type', 'audio/mpeg');
      res.end('ID3-fake');
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  });
});

server.listen(port, '127.0.0.1', () => {
  process.stderr.write(`[Fake] Listening on 127.0.0.1:${port}\n`);
});

if (exitAfterMs > 0) {
  setTimeout(() => {
    process.stderr.write('[Fake] simulated crash\n');
    process.exit(3);
  }, exitAfterMs);
}
