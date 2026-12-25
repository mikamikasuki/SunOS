import { beliefRoutes } from './routes/beliefs.js';
import { trainingRoutes } from './routes/training.js';
import { fitnessRoutes } from './routes/fitness.js';
import Fastify from 'fastify';
import { createHash, timingSafeEqual } from 'node:crypto';
import { ZodError } from 'zod';
import { AiError, AiService } from './ai/index.js';
import type { Db } from './db.js';
import { HttpError, type Ctx } from './http.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { healthRoutes } from './routes/health.js';
import { inboxRoutes } from './routes/inbox.js';
import { journalRoutes } from './routes/journal.js';
import { mapRoutes } from './routes/maps.js';
import { scoutRoutes } from './routes/scouts.js';
import { settingsRoutes } from './routes/settings.js';
import { chatRoutes } from './routes/chat.js';
import { taskRoutes } from './routes/tasks.js';
import { workflowRoutes } from './routes/workflows.js';
import { backupRoutes } from './routes/backup.js';
import { lifestyleRoutes } from './routes/lifestyle.js';
import { briefRoutes } from './routes/brief.js';
import { investRoutes } from './domains/invest/routes.js';
import { WorkflowEngine } from './workflows/engine.js';

export interface AppOptions { db: Db; allowedOrigins?: string[] }

// Wrong LAN tokens per client address. Guessing a token over the network gets 20 tries per 10 minutes.
const lanFailures = new Map<string, number[]>();
const LAN_WINDOW_MS = 10 * 60_000, LAN_MAX_FAILURES = 20;
function lanLockedOut(remote: string) {
  const recent = (lanFailures.get(remote) ?? []).filter((at) => Date.now() - at < LAN_WINDOW_MS);
  if (recent.length) lanFailures.set(remote, recent); else lanFailures.delete(remote);
  return recent.length >= LAN_MAX_FAILURES;
}
function recordLanFailure(remote: string) {
  lanFailures.set(remote, [...(lanFailures.get(remote) ?? []), Date.now()].slice(-LAN_MAX_FAILURES));
}

export async function createApp({ db, allowedOrigins }: AppOptions) {
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  const origins = new Set((allowedOrigins ?? ['http://127.0.0.1:4300', 'http://localhost:4300']).map((origin) => origin.trim()).filter(Boolean));
  const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  for (const origin of origins) {
    try { localHosts.add(new URL(origin).hostname.replace(/^\[|\]$/g, '').toLowerCase()); } catch {}
  }
  const allowLan = process.env.SUNOS_ALLOW_LAN === 'true';
  const lanToken = process.env.SUNOS_LAN_TOKEN?.trim();
  const tokenDigest = (token: string) => createHash('sha256').update(token).digest();
  const expectedLanToken = lanToken ? tokenDigest(lanToken) : null;
  const ai = new AiService(db);
  void ai.flushRecords();
  const engine = new WorkflowEngine(db, ai);
  const ctx: Ctx = { db, ai, engine };

  // Local-first: only loopback clients, and browser writes only from the SunOS web origin.
  // Action endpoints are often called with a JSON content type and no body.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (!body || !String(body).trim()) return done(null, {});
    try { done(null, JSON.parse(String(body))); } catch { done(new HttpError(400, 'INVALID_JSON', '请求内容不是有效的 JSON'), undefined); }
  });

  // File uploads (health exports) are streamed by their handlers.
  app.addContentTypeParser(['application/octet-stream', 'application/zip', 'application/xml', 'text/xml'], (_req, _payload, done) => done(null));

  app.addHook('onRequest', async (req, reply) => {
    const remote = req.socket.remoteAddress ?? '';
    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote);
    if (!loopback) {
      if (!allowLan) throw new HttpError(403, 'LOCAL_ONLY', '仅允许本机访问');
      if (!expectedLanToken) throw new HttpError(503, 'LAN_TOKEN_REQUIRED', '局域网访问尚未配对：请在服务端配置SUNOS_LAN_TOKEN，客户端使用Authorization: Bearer令牌；本机访问无需登录');
      if (lanLockedOut(remote)) throw new HttpError(429, 'LAN_TOO_MANY_ATTEMPTS', '这台设备输错令牌的次数太多，请 10 分钟后再试');
      const supplied = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1];
      if (!supplied || !timingSafeEqual(expectedLanToken, tokenDigest(supplied))) {
        if (supplied) recordLanFailure(remote);
        reply.header('WWW-Authenticate', 'Bearer');
        throw new HttpError(401, 'LAN_UNPAIRED', '这台设备尚未配对，请提供局域网访问令牌');
      }
    }
    // DNS rebinding: a page on another hostname that resolves to 127.0.0.1 sends no Origin on same-origin reads,
    // so the Host header must name the loopback interface too.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    if (!localHosts.has(host)) throw new HttpError(403, 'HOST_REJECTED', '请求的主机名不被允许');
    const origin = req.headers.origin;
    if (origin && !origins.has(origin)) throw new HttpError(403, 'ORIGIN_REJECTED', '请求来源不被允许');
    // Browser subresource GETs can omit Origin; CLI clients have no Fetch Metadata headers.
    const site = req.headers['sec-fetch-site'];
    if (!origin && (site === 'cross-site' || site === 'same-site')) {
      let trustedReferrer = false;
      try { trustedReferrer = origins.has(new URL(req.headers.referer ?? '').origin); } catch {}
      if (!trustedReferrer) throw new HttpError(403, 'ORIGIN_REJECTED', '跨站浏览器请求不能访问本地工作台，请从工作台页面操作');
    }
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof ZodError) {
      // A single problem with a message written for users (Chinese, e.g. 「消息最多 8000 个字」) is shown as is;
      // zod's own English defaults stay behind the generic message.
      const only = error.issues.length === 1 && /[一-龥]/.test(error.issues[0].message) ? error.issues[0].message : null;
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: only ?? '输入不完整或格式有误', fields: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } });
    }
    if (error instanceof HttpError || error instanceof AiError) {
      return reply.code(error.status).send({
        error: { code: error.code, message: error.message },
        ...(error instanceof AiError && error.partialText !== undefined
          ? { partial: { status: 'partial', text: error.partialText } }
          : {}),
      });
    }
    const typed = error as { statusCode?: number; code?: string; message?: string };
    if (typed.code?.startsWith('FST_ERR')) return reply.code(typed.statusCode ?? 400).send({ error: { code: 'REQUEST_INVALID', message: typed.message } });
    console.error(error);
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: '服务内部错误' } });
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } }));
  app.get('/api/health', async () => ({ ok: true }));
  for (const register of [settingsRoutes, mapRoutes, taskRoutes, journalRoutes, inboxRoutes, workflowRoutes, scoutRoutes, chatRoutes, healthRoutes, investRoutes, dashboardRoutes, backupRoutes, lifestyleRoutes, briefRoutes, beliefRoutes, trainingRoutes, fitnessRoutes]) register(app, ctx);
  return { app, ctx };
}
