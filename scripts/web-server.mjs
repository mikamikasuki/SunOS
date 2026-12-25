import { existsSync } from 'node:fs';
import { Server } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { createApiProxy, isApiPath } from './web-proxy.mjs';

if (existsSync('.env')) process.loadEnvFile('.env');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
};
const dev = args.includes('--dev');
process.env.NODE_ENV = dev ? 'development' : 'production';
const { default: next } = await import('next');
const hostname = option('--hostname', process.env.SUNOS_WEB_HOST ?? '127.0.0.1');
const port = Number(option('--port', process.env.SUNOS_WEB_PORT ?? '4300'));
const loopback = (address) => ['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1'].includes(address);
const allowLan = process.env.SUNOS_ALLOW_LAN === 'true';
const token = process.env.SUNOS_LAN_TOKEN?.trim();
const digest = (value) => createHash('sha256').update(value).digest();
const expected = token ? digest(token) : null;
const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
for (const origin of (process.env.SUNOS_ALLOWED_ORIGINS ?? '').split(',')) {
  try { localHosts.add(new URL(origin.trim()).hostname.replace(/^\[|\]$/g, '').toLowerCase()); } catch {}
}
if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Web 主机名或端口无效');
if (!loopback(hostname) && !allowLan) throw new Error('局域网监听需要显式设置 SUNOS_ALLOW_LAN=true');

// Wrong tokens per client address: 20 tries per 10 minutes, so a token cannot be guessed over the network.
const failures = new Map();
const lockedOut = (remote) => {
  const recent = (failures.get(remote) ?? []).filter((at) => Date.now() - at < 600_000);
  if (recent.length) failures.set(remote, recent); else failures.delete(remote);
  return recent.length >= 20;
};
const recordFailure = (remote) => failures.set(remote, [...(failures.get(remote) ?? []), Date.now()].slice(-20));

function access(request) {
  // Check the actual peer before Next rewrites /api to a loopback connection.
  if (loopback(request.socket.remoteAddress)) {
    let host = '';
    try {
      const url = new URL(`http://${request.headers.host ?? ''}`);
      if (!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {}
    return localHosts.has(host) ? null : { status: 403, code: 'HOST_REJECTED', message: '请使用本机地址或配置的局域网地址打开 SunOS' };
  }
  if (!allowLan) return { status: 403, code: 'LOCAL_ONLY', message: '仅允许本机访问' };
  if (!expected) return { status: 503, code: 'LAN_TOKEN_REQUIRED', message: '局域网访问尚未配对，请在服务端配置 SUNOS_LAN_TOKEN' };
  const authorization = request.headers.authorization ?? '';
  let supplied = /^Bearer\s+(.+)$/i.exec(authorization)?.[1];
  const basic = /^Basic\s+([A-Za-z0-9+/]+=*)$/i.exec(authorization)?.[1];
  if (!supplied && basic) {
    const credentials = Buffer.from(basic, 'base64').toString('utf8');
    const colon = credentials.indexOf(':');
    if (colon >= 0) supplied = credentials.slice(colon + 1);
  }
  if (lockedOut(request.socket.remoteAddress ?? '')) return { status: 429, code: 'LAN_TOO_MANY_ATTEMPTS', message: '这台设备输错令牌的次数太多，请 10 分钟后再试' };
  if (supplied && timingSafeEqual(expected, digest(supplied))) return null;
  if (supplied) recordFailure(request.socket.remoteAddress ?? '');
  return { status: 401, code: 'LAN_UNPAIRED', message: '请使用用户名 sunos、局域网访问令牌作为密码配对这台设备' };
}

const challenge = 'Basic realm="SunOS LAN", charset="UTF-8"';
class WebServer extends Server {
  emit(event, ...values) {
    // Next installs its own upgrade listeners. Gate the event before any listener can proxy it.
    if (event === 'upgrade') {
      const [request, socket] = values;
      const denied = access(request);
      if (denied) {
        socket.end(`HTTP/1.1 ${denied.status} Access denied\r\nConnection: close\r\nCache-Control: no-store\r\n${denied.status === 401 ? `WWW-Authenticate: ${challenge}\r\n` : ''}\r\n`);
        return false;
      }
    }
    return super.emit(event, ...values);
  }
}

const proxyApi = createApiProxy(process.env.SUNOS_API_ORIGIN || 'http://127.0.0.1:4311');

let app;
const server = new WebServer(async (request, response) => {
  const denied = access(request);
  if (denied) {
    response.writeHead(denied.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(denied.status === 401 ? { 'www-authenticate': challenge } : {}) });
    response.end(JSON.stringify({ error: { code: denied.code, message: denied.message } }));
    return;
  }
  // /api streams straight to the API (see scripts/web-proxy.mjs for why it no longer goes through Next).
  if (isApiPath(request.url)) { proxyApi(request, response); return; }
  try { await app.getRequestHandler()(request, response); }
  catch {
    if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ error: { code: 'WEB_REQUEST_FAILED', message: '页面请求未能完成，请重试' } }));
  }
});
// Long AI responses and user uploads retain their existing ability to stream without a new deadline.
server.requestTimeout = 0;
app = next({ dev, dir: resolve('apps/web'), hostname, port, httpServer: server });
await app.prepare();
await new Promise((resolveReady, reject) => { server.once('error', reject); server.listen(port, hostname, resolveReady); });
console.log(`SunOS Web: http://${hostname.includes(':') ? `[${hostname}]` : hostname}:${port}`);

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  const stopped = new Promise((resolveStopped) => server.close(resolveStopped));
  try { await app.close(); await stopped; }
  catch { process.exitCode = 1; }
}
process.on('SIGINT', close);
process.on('SIGTERM', close);
