import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

export interface FakeAceServerState {
  lm: 'ok' | 'disabled';
  synth: 'ok' | 'disabled';
  maxBatch: number;
  /** 下一次 /lm、/synth 返回的异常状态码；null 表示正常响应 */
  nextLmError: number | null;
  nextSynthError: number | null;
  /** /synth 响应前的延迟，用于测试排队 */
  synthDelayMs: number;
}

export interface RecordedAceRequest {
  method: string;
  path: string;
  json: () => unknown;
  form: () => Promise<FormData>;
}

export interface FakeAceServer {
  port: number;
  baseUrl: string;
  state: FakeAceServerState;
  requests: RecordedAceRequest[];
  close: () => Promise<void>;
}

export const FAKE_AUDIO_PREFIX = 'ID3-fake-audio-';

const DEFAULT_ACE_REQUEST = {
  caption: '',
  lyrics: '',
  bpm: 0,
  duration: 0,
  keyscale: '',
  timesignature: '',
  vocal_language: '',
  batch_size: 1,
  seed: -1,
  lm_temperature: 0.85,
  lm_cfg_scale: 2,
  lm_top_p: 0.9,
  lm_top_k: 0,
  lm_negative_prompt: '',
  use_cot_caption: true,
  audio_codes: '',
  inference_steps: 0,
  guidance_scale: 0,
  shift: 0,
  audio_cover_strength: 0.5,
  repainting_start: -1,
  repainting_end: -1,
};

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(payload));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 启动一个模拟 ace-server 的本地 HTTP 服务（接口行为依据 tools/ace-server.cpp） */
export async function startFakeAceServer(overrides: Partial<FakeAceServerState> = {}): Promise<FakeAceServer> {
  const state: FakeAceServerState = {
    lm: 'ok',
    synth: 'ok',
    maxBatch: 2,
    nextLmError: null,
    nextSynthError: null,
    synthDelayMs: 0,
    ...overrides,
  };
  const requests: RecordedAceRequest[] = [];

  const server: Server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      const url = new URL(req.url ?? '/', 'http://acestep.local');
      const contentType = String(req.headers['content-type'] ?? '');
      requests.push({
        method: req.method ?? 'GET',
        path: url.pathname,
        json: () => JSON.parse(body.toString('utf8')) as unknown,
        form: async () => new Response(body, { headers: { 'content-type': contentType } }).formData(),
      });

      if (url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok' });
        return;
      }

      if (url.pathname === '/props') {
        sendJson(res, 200, {
          status: { lm: state.lm, synth: state.synth },
          cli: {
            lm: 'C:/models/acestep-5Hz-lm-0.6B-Q8_0.gguf',
            embedding: 'C:/models/Qwen3-Embedding-0.6B-Q8_0.gguf',
            dit: 'C:/models/acestep-v15-turbo-Q8_0.gguf',
            vae: 'C:/models/vae-BF16.gguf',
            lora: '',
            lora_scale: 1,
            max_seq: 8192,
            max_batch: state.maxBatch,
            mp3_bitrate: 128,
            vae_chunk: 256,
            vae_overlap: 64,
            sleep: 0,
          },
          default: DEFAULT_ACE_REQUEST,
        });
        return;
      }

      if (url.pathname === '/lm') {
        if (state.lm === 'disabled') {
          sendJson(res, 501, { error: 'LM pipeline not loaded (requires --lm)' });
          return;
        }
        if (state.nextLmError !== null) {
          const status = state.nextLmError;
          state.nextLmError = null;
          sendJson(res, status, { error: 'injected lm error' });
          return;
        }

        const parsed: unknown = JSON.parse(body.toString('utf8'));
        if (!isRecord(parsed)) {
          sendJson(res, 400, { error: 'invalid JSON' });
          return;
        }
        const batch = Math.min(Math.max(Number(parsed.batch_size ?? 1), 1), state.maxBatch);
        const enriched = Array.from({ length: batch }, (_, index) => ({
          ...DEFAULT_ACE_REQUEST,
          ...parsed,
          caption: `${String(parsed.caption ?? '')} [enriched]`,
          lyrics: typeof parsed.lyrics === 'string' && parsed.lyrics.length > 0 ? parsed.lyrics : '[Verse]\ngenerated lyrics',
          bpm: 120,
          duration: 60,
          keyscale: 'C Major',
          timesignature: '4',
          vocal_language: 'zh',
          seed: 1000 + index,
          audio_codes: '1,2,3',
        }));
        sendJson(res, 200, enriched);
        return;
      }

      if (url.pathname === '/synth') {
        if (state.synth === 'disabled') {
          sendJson(res, 501, { error: 'synth pipeline not loaded (requires --embedding --dit --vae)' });
          return;
        }
        if (state.nextSynthError !== null) {
          const status = state.nextSynthError;
          state.nextSynthError = null;
          sendJson(res, status, { error: 'injected synth error' });
          return;
        }
        if (state.synthDelayMs > 0) await delay(state.synthDelayMs);

        const mime = url.searchParams.get('wav') === '1' ? 'audio/wav' : 'audio/mpeg';
        let aceRequests: unknown[];
        let sourceMarker = '';

        if (contentType.includes('multipart/form-data')) {
          const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
          const requestPart = form.get('request');
          if (typeof requestPart !== 'string') {
            sendJson(res, 400, { error: "multipart: missing 'request' part" });
            return;
          }
          aceRequests = [JSON.parse(requestPart)];
          const audioPart = form.get('audio');
          if (audioPart instanceof File) sourceMarker = `-src:${await audioPart.text()}`;
        } else {
          const parsed: unknown = JSON.parse(body.toString('utf8'));
          aceRequests = Array.isArray(parsed) ? parsed : [parsed];
        }

        const count = Math.min(aceRequests.length, state.maxBatch);
        const parts = Array.from({ length: count }, (_, index) =>
          Buffer.from(`${FAKE_AUDIO_PREFIX}${index}${sourceMarker}`, 'utf8'),
        );

        if (count === 1) {
          res.statusCode = 200;
          res.setHeader('Content-Type', mime);
          res.end(parts[0]);
          return;
        }

        const boundary = 'ace-batch-boundary';
        const chunks: Buffer[] = [];
        for (const part of parts) {
          chunks.push(Buffer.from(`--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`, 'utf8'), part, Buffer.from('\r\n', 'utf8'));
        }
        chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
        res.setHeader('Content-Type', `multipart/mixed; boundary=${boundary}`);
        res.end(Buffer.concat(chunks));
        return;
      }

      sendJson(res, 404, { error: 'not found' });
    })();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
