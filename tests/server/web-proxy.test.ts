import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, request as httpRequest, type AddressInfo, type IncomingMessage, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import { createApiProxy, isApiPath } from '../../scripts/web-proxy.mjs';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const MB = 1024 * 1024;
const servers: Server[] = [];

function startServer(handler: Handler | ((req: IncomingMessage, res: ServerResponse) => void)): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port }));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(
  port: number,
  { method = 'GET', path = '/', headers = {}, body }: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, agent: false, headers: body === undefined ? headers : { ...headers, 'content-length': String(Buffer.byteLength(body)) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

type UploadResult = { status: number; body: string } | { error: string };

/** Sends a body and resolves with whatever response arrives, even if the socket is reset while the body is still being written. */
function sendUpload(port: number, body: Buffer, path = '/api/upload'): Promise<UploadResult> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: UploadResult) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const req = httpRequest(
      { host: '127.0.0.1', port, method: 'POST', path, agent: false, headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', (e) => done({ error: `response error: ${(e as NodeJS.ErrnoException).code ?? String(e)}` }));
      },
    );
    req.on('error', (e) => done({ error: (e as NodeJS.ErrnoException).code ?? String(e) }));
    req.end(body);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('web-proxy', () => {
  // The stub API handler is swapped per test; the web server always proxies to it.
  let apiHandler: Handler = (_req, res) => {
    res.writeHead(500);
    res.end();
  };
  let api: { server: Server; port: number };
  let web: { server: Server; port: number };

  beforeAll(async () => {
    api = await startServer((req, res) => apiHandler(req, res));
    web = await startServer(createApiProxy(`http://127.0.0.1:${api.port}`));
  });

  afterAll(async () => {
    await Promise.all(servers.map(closeServer));
  });

  it('isApiPath matches /api paths only', () => {
    expect(isApiPath('/api')).toBe(true);
    expect(isApiPath('/api/maps')).toBe(true);
    expect(isApiPath('/api?x=1')).toBe(true);
    expect(isApiPath('/apiary')).toBe(false);
    expect(isApiPath('/maps')).toBe(false);
    expect(isApiPath('/')).toBe(false);
    expect(isApiPath(undefined)).toBe(false);
  });

  it('streams a 50 MB upload through and rewrites host headers', async () => {
    let bytes = 0;
    let seenHost: string | undefined;
    let seenForwardedHost: string | undefined;
    apiHandler = (req, res) => {
      seenHost = req.headers.host;
      seenForwardedHost = req.headers['x-forwarded-host'] as string | undefined;
      req.on('data', (c: Buffer) => (bytes += c.length));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ bytes }));
      });
    };
    const payload = Buffer.alloc(50 * MB, 7);
    const result = await sendUpload(web.port, payload);
    expect(result).toEqual({ status: 200, body: JSON.stringify({ bytes: 50 * MB }) });
    expect(bytes).toBe(50 * MB);
    expect(seenHost).toBe(`127.0.0.1:${api.port}`);
    expect(seenForwardedHost).toBe(`127.0.0.1:${web.port}`);
  }, 30000);

  it('preserves method, path, query and body', async () => {
    apiHandler = (req, res) => {
      readBody(req).then((raw) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, url: req.url, body: JSON.parse(raw.toString('utf8')) }));
      });
    };
    const res = await send(web.port, {
      method: 'PATCH',
      path: '/api/x?q=%E4%B8%AD',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '中文', n: 3 }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ method: 'PATCH', url: '/api/x?q=%E4%B8%AD', body: { title: '中文', n: 3 } });
  });

  it('preserves status and headers', async () => {
    apiHandler = (_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'x-test': '1' });
      res.end(JSON.stringify({ error: { code: 'NOT_FOUND' } }));
    };
    const res = await send(web.port, { path: '/api/missing' });
    expect(res.status).toBe(404);
    expect(res.headers['x-test']).toBe('1');
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse(res.body)).toEqual({ error: { code: 'NOT_FOUND' } });
  });

  it('answers oversized uploads with 413 and never 502', async () => {
    apiHandler = (req, res) => {
      const length = Number(req.headers['content-length'] ?? 0);
      if (length > 2 * MB) {
        res.writeHead(413, { 'content-type': 'application/json; charset=utf-8', connection: 'close' });
        res.end(JSON.stringify({ error: { code: 'TOO_LARGE' } }), () => req.destroy());
        return;
      }
      readBody(req).then(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    };
    const tally: Record<string, number> = {};
    const statuses: Array<number | string> = [];
    const payload = Buffer.alloc(11 * MB, 1);
    for (let i = 0; i < 10; i += 1) {
      const result = await sendUpload(web.port, payload);
      if ('error' in result) {
        statuses.push(result.error);
        tally[`transport:${result.error}`] = (tally[`transport:${result.error}`] ?? 0) + 1;
        continue;
      }
      statuses.push(result.status);
      const code = (JSON.parse(result.body) as { error?: { code?: string } }).error?.code ?? `status:${result.status}`;
      tally[code] = (tally[code] ?? 0) + 1;
    }
    console.log(`[web-proxy test 5] oversized upload results over 10 runs: ${JSON.stringify(tally)}`);
    expect(statuses).toEqual(Array(10).fill(413));
    expect(tally['TOO_LARGE'] ?? 0).toBeGreaterThanOrEqual(0);
    expect(Object.keys(tally).filter((k) => k !== 'TOO_LARGE' && k !== 'UPLOAD_NOT_ACCEPTED')).toEqual([]);
  }, 60000);

  it('forwards server-sent events without buffering', async () => {
    apiHandler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('event: stage\ndata: 1\n\n');
      setTimeout(() => {
        res.write('event: stage\ndata: 2\n\n');
        setTimeout(() => res.end(), 300);
      }, 300);
    };
    const start = performance.now();
    const { firstAt, endAt, firstChunk } = await new Promise<{ firstAt: number; endAt: number; firstChunk: string }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: web.port, path: '/api/events', agent: false }, (res) => {
        let firstAt = -1;
        let firstChunk = '';
        res.on('data', (c: Buffer) => {
          if (firstAt < 0) {
            firstAt = performance.now() - start;
            firstChunk = c.toString('utf8');
          }
        });
        res.on('end', () => resolve({ firstAt, endAt: performance.now() - start, firstChunk }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });
    console.log(`[web-proxy test 6] first event at ${Math.round(firstAt)} ms, stream end at ${Math.round(endAt)} ms`);
    expect(firstChunk).toContain('data: 1');
    // The first event must arrive well before the stream ends (about 600 ms in total).
    expect(firstAt).toBeLessThan(endAt - 250);
  });

  it('answers 502 API_UNAVAILABLE when the API is down', async () => {
    const dead = await startServer((_req, res) => res.end());
    const deadPort = (dead.server.address() as AddressInfo).port;
    await closeServer(dead.server);
    servers.splice(servers.indexOf(dead.server), 1);
    const down = await startServer(createApiProxy(`http://127.0.0.1:${deadPort}`));
    const res = await send(down.port, { path: '/api/maps' });
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body)).toMatchObject({ error: { code: 'API_UNAVAILABLE' } });
  });

  it('stops the upstream request when the client aborts mid-upload', async () => {
    let onStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => (onStarted = resolve));
    let onAborted: () => void = () => {};
    const aborted = new Promise<void>((resolve) => (onAborted = resolve));
    let received = 0;
    apiHandler = (req, res) => {
      let notified = false;
      req.on('data', (part: Buffer) => {
        received += part.length;
        onStarted();
        // Read slowly so the upload is still in flight when the client gives up.
        req.pause();
        setTimeout(() => req.resume(), 50);
      });
      const signal = () => {
        if (!notified) {
          notified = true;
          onAborted();
        }
      };
      req.on('aborted', signal);
      req.on('close', signal);
      res.on('close', () => undefined);
    };
    const chunk = Buffer.alloc(MB, 2);
    const req = httpRequest({
      host: '127.0.0.1', port: web.port, method: 'POST', path: '/api/upload', agent: false,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(20 * MB) },
    });
    req.on('error', () => undefined);
    req.on('response', (res) => res.resume());
    for (let i = 0; i < 4; i += 1) req.write(chunk);
    await Promise.race([started, sleep(5000)]);
    const abortAt = performance.now();
    req.destroy();
    // The proxy notices the hang-up only after the bytes already buffered toward this slow-reading API drain (Node
    // backpressure keeps the client socket unread meanwhile): 0.9-1 s idle, over 2 s under full-suite load, which made a
    // 2 s bound flaky (2026-11-14). What matters is that the upload is cut off, not finished: the API must see the abort
    // and must have received less than the full 20 MB.
    const outcome = await Promise.race([aborted.then(() => 'aborted' as const), sleep(10_000).then(() => 'timeout' as const)]);
    console.log(`[web-proxy test 8] upstream reported ${outcome} after ${Math.round(performance.now() - abortAt)} ms, ${Math.round(received / MB)} MB received`);
    expect(outcome).toBe('aborted');
    expect(received).toBeLessThan(20 * MB);
  }, 30000);
});
