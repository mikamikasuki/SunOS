import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { PassThrough, pipeline, Readable } from 'node:stream';
import { brotliDecompress, createBrotliDecompress, createGunzip, createInflate, gunzip, inflate } from 'node:zlib';
import { promisify } from 'node:util';
import { redirectFetch } from './redirect-fetch.js';

/** Only for URLs supplied by third-party public feeds/data sources, never user-configured local tools. */
function publicAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b, c, d] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || (b === 0 && (c === 2 || (c === 0 && d !== 9 && d !== 10))) || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  // Public IPv6 unicast. Excludes loopback, mapped IPv4, link-local, ULA, multicast and translation prefixes.
  if (isIP(address) !== 6 || !/^[23]/i.test(address) || /^2002:/i.test(address)) return false;
  const [first, second] = address.split(':');
  const secondGroup = Number.parseInt(second || '0', 16);
  return !(first.toLowerCase() === '2001' && (secondGroup === 0 || secondGroup === 0x2 || secondGroup === 0xdb8
    || (secondGroup >= 0x10 && secondGroup <= 0x1f) || (secondGroup >= 0x20 && secondGroup <= 0x2f)));
}

async function publicRequest(value: string, init: RequestInit = {}, streaming = false): Promise<Response> {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('公开来源必须使用不含登录凭据的 HTTP/HTTPS 地址');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  init.signal?.throwIfAborted();
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await new Promise<{ address: string; family: number }[]>((resolve, reject) => {
    const abort = () => reject(init.signal?.reason ?? new Error('请求已取消'));
    init.signal?.addEventListener('abort', abort, { once: true });
    lookup(hostname, { all: true, verbatim: true }).then(resolve, reject).finally(() => init.signal?.removeEventListener('abort', abort));
  });
  if (!addresses.length || addresses.some((item) => !publicAddress(item.address))) throw new Error('第三方公开来源指向本机或非公开网络，未读取该页面');
  const pinned = addresses[0];
  init.signal?.throwIfAborted();
  const headers = new Headers(init.headers);
  headers.set('accept-encoding', 'identity');
  if (init.body != null && typeof init.body !== 'string') throw new Error('公开来源请求正文需要是文本');
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: init.method ?? 'GET', headers: Object.fromEntries(headers), signal: init.signal ?? undefined,
      agent: false,
      // Pin the validated DNS result to this connection; do not resolve again after the check.
      lookup: (_host, options, callback) => {
        if ((options as { all?: boolean }).all) (callback as unknown as (error: Error | null, addresses: { address: string; family: number }[]) => void)(null, addresses);
        else callback(null, pinned.address, pinned.family);
      },
    }, (response) => {
      if (streaming) {
        const status = response.statusCode ?? 502;
        const resultHeaders = new Headers();
        for (const [key, value] of Object.entries(response.headers)) if (value !== undefined && !['content-encoding', 'content-length'].includes(key)) resultHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
        response.once('aborted', () => response.destroy(new Error('公开来源响应中断')));
        if ([101, 204, 205, 304].includes(status) || init.method === 'HEAD') {
          response.destroy();
          resolve(new Response(null, { status, headers: resultHeaders }));
          return;
        }
        const encoding = response.headers['content-encoding'];
        const decompressor = encoding === 'gzip' ? createGunzip() : encoding === 'deflate' ? createInflate() : encoding === 'br' ? createBrotliDecompress() : null;
        const output = new PassThrough();
        if (decompressor) pipeline(response, decompressor, output, () => {});
        else pipeline(response, output, () => {});
        resolve(new Response(Readable.toWeb(output) as ReadableStream<Uint8Array>, { status, headers: resultHeaders }));
        return;
      }
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.once('error', reject);
      response.once('aborted', () => reject(new Error('公开来源响应中断')));
      response.once('end', async () => {
        try {
          let bytes: Uint8Array = Buffer.concat(chunks);
          const encoding = response.headers['content-encoding'];
          if (encoding === 'gzip') bytes = await promisify(gunzip)(bytes);
          else if (encoding === 'deflate') bytes = await promisify(inflate)(bytes);
          else if (encoding === 'br') bytes = await promisify(brotliDecompress)(bytes);
          init.signal?.throwIfAborted();
          const resultHeaders = new Headers();
          for (const [key, value] of Object.entries(response.headers)) if (value !== undefined && !['content-encoding', 'content-length'].includes(key)) resultHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
          const status = response.statusCode ?? 502;
          resolve(new Response([101, 204, 205, 304].includes(status) || init.method === 'HEAD' ? null : new Uint8Array(bytes), { status, headers: resultHeaders }));
        } catch (error) { reject(error); }
      });
    });
    request.once('upgrade', (_response, socket) => { socket.destroy(); reject(new Error('公开来源不支持协议升级')); });
    request.once('error', reject);
    request.end(init.body ?? undefined);
  });
}

export async function publicFetch(url: string, init: RequestInit = {}) {
  const pinnedFetch = ((input: string | URL | Request, options?: RequestInit) => publicRequest(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, options)) as typeof fetch;
  return redirectFetch(url, init, pinnedFetch);
}

/** Streaming variant for bounded readers that must be able to cancel the network response early. */
export async function publicFetchStreaming(url: string, init: RequestInit = {}) {
  const pinnedFetch = ((input: string | URL | Request, options?: RequestInit) => publicRequest(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, options, true)) as typeof fetch;
  return redirectFetch(url, init, pinnedFetch);
}
