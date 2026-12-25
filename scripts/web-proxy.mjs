import { request as httpRequest } from 'node:http';

/**
 * Headers that describe one connection and must not be passed on (RFC 9110 §7.6.1). Forwarding the API's
 * `connection: close` made the web server hang up on a browser that was still uploading, so it saw a broken pipe
 * instead of the 413 answer.
 */
const hopByHop = new Set(['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'upgrade', 'proxy-authenticate', 'proxy-authorization']);
const endToEnd = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !hopByHop.has(name.toLowerCase())));

/** True for the paths the web server hands straight to the API. */
export const isApiPath = (url) => url === '/api' || Boolean(url?.startsWith('/api/') || url?.startsWith('/api?'));

/**
 * /api goes straight to the API server as a stream instead of through Next's rewrite. Next copies each proxied request
 * body and stops at 10 MB (experimental.proxyClientMaxBodySize, and it keeps the whole copy in memory), so restoring
 * a backup with photos or importing an Apple Health export hung forever (2026-11-13). Streaming has no size limit,
 * keeps memory flat and does not buffer server-sent events. Callers run their access checks first.
 */
export function createApiProxy(origin) {
  const apiOrigin = new URL(origin);
  return function proxyApi(request, response) {
    let replied = false;
    const upstream = httpRequest({
      protocol: apiOrigin.protocol, hostname: apiOrigin.hostname, port: apiOrigin.port, path: request.url, method: request.method,
      headers: { ...endToEnd(request.headers), host: apiOrigin.host, 'x-forwarded-host': request.headers.host ?? '', 'x-forwarded-proto': 'http' },
    }, (reply) => {
      replied = true;
      // The API may answer before reading the whole upload (413). Read and drop the rest, so the sender can finish
      // writing and read this answer instead of failing with a broken pipe.
      const forward = () => {
        if (response.headersSent || response.writableEnded) return;
        response.writeHead(reply.statusCode ?? 502, endToEnd(reply.headers));
        reply.pipe(response);
      };
      if (request.readableEnded) { forward(); return; }
      request.unpipe(upstream);
      request.resume();
      const timer = setTimeout(forward, 30_000);
      request.once('end', () => { clearTimeout(timer); forward(); });
    });
    upstream.on('error', () => {
      if (!request.readableEnded) { request.unpipe(upstream); request.resume(); }
      // The API may answer before it has read the whole body (413 for an oversized upload) and close the connection;
      // the write error that follows must not replace that answer, so give the reply a moment to arrive first. When
      // the connection was reset the answer itself can be lost; a large upload cut off that way was almost always
      // refused for its size, so say that instead of claiming the service is down.
      const answer = () => {
        if (replied || response.writableEnded) return;
        const large = Number(request.headers['content-length'] ?? 0) > 1024 * 1024;
        if (!response.headersSent) response.writeHead(large ? 413 : 502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ error: large
          ? { code: 'UPLOAD_NOT_ACCEPTED', message: '上传没有完成：文件可能超过了这个功能允许的大小，请换小一点的文件再试' }
          : { code: 'API_UNAVAILABLE', message: '本地服务没有响应，请确认 SunOS 服务正在运行' } }));
      };
      // Answer once the sender has finished writing (at most 30 s), so it is reading when the answer comes rather than
      // still writing into a connection that is being closed.
      setTimeout(() => {
        if (request.readableEnded || request.destroyed) answer();
        else { const timer = setTimeout(answer, 30_000); request.once('end', () => { clearTimeout(timer); answer(); }); }
      }, 200);
    });
    // The browser went away mid-request (e.g. a cancelled upload): stop sending to the API too. 'aborted' is deprecated
    // and was not always emitted in time under load (web-proxy test 8 timed out in a full-suite run, 2026-11-14), so a
    // request that closes before it completed counts as aborted as well.
    const stop = () => { if (!upstream.destroyed) upstream.destroy(); };
    request.on('aborted', stop);
    request.on('close', () => { if (!request.complete) stop(); });
    request.pipe(upstream);
  };
}
