import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../apps/server/src/app.js';
import { createDb, migrate, type Db } from '../../apps/server/src/db.js';
import type { Ctx } from '../../apps/server/src/http.js';

export const REPO_ROOT = resolve(import.meta.dirname, '../..');

/** Tiny .env parser: values are never printed. */
export function loadEnv(): Record<string, string> {
  const file = resolve(REPO_ROOT, '.env');
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

function envValue(key: string): string | undefined {
  return process.env[key] || loadEnv()[key];
}

export interface Reply { status: number; body: any; raw: string }

export interface TestApp {
  app: FastifyInstance;
  ctx: Ctx;
  db: Db;
  dbName: string;
  /** False when `keep` reused a database that already existed (its data is still there). */
  fresh: boolean;
  call: (method: string, url: string, body?: unknown, headers?: Record<string, string>, remoteAddress?: string) => Promise<Reply>;
  close: () => Promise<void>;
}

/**
 * Creates an isolated throwaway database (never the user's `app` data), migrates it,
 * and builds the real Fastify app against it. Requests come from loopback without an Origin.
 */
/**
 * An app on its own database. By default the database gets a random name and is dropped on close. With `keep`
 * (used by the sandbox), `dbName` names it, an existing one is reused as it is, and close never drops it.
 */
export async function setupTestApp(options: { afterDatabaseCreated?: (dbName: string) => void | Promise<void>; prefix?: string; allowedOrigins?: string[]; dbName?: string; keep?: boolean } = {}): Promise<TestApp> {
  const appBase = envValue('DATABASE_URL');
  const adminBase = envValue('MIGRATION_DATABASE_URL') || appBase;
  if (!appBase || !adminBase) throw new Error('DATABASE_URL / MIGRATION_DATABASE_URL missing from environment and .env');
  if (options.keep && !options.dbName) throw new Error('keep needs a fixed dbName');
  if (options.dbName && !/^[a-z0-9_]+$/.test(options.dbName)) throw new Error(`invalid database name ${options.dbName}`);
  const dbName = options.dbName ?? `${options.prefix ?? 'sunos_test'}_${randomBytes(6).toString('hex')}`;
  if (new URL(appBase).pathname.slice(1) === dbName) throw new Error(`refusing to use the app database ${dbName}`);
  let created = false;
  const retarget = (base: string) => {
    const u = new URL(base);
    u.pathname = `/${dbName}`;
    return u.toString();
  };
  const dropTestDatabase = async () => {
    const drop = new pg.Client({ connectionString: adminBase });
    await drop.connect();
    try {
      await drop.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()', [dbName]);
      await drop.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    } finally {
      await drop.end();
    }
  };

  const admin = new pg.Client({ connectionString: adminBase });
  let db: Db | undefined;
  let app: FastifyInstance | undefined;
  let ctx: Ctx | undefined;
  try {
    await admin.connect();
    try {
      const exists = options.keep && (await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [dbName])).rowCount;
      if (!exists) {
        await admin.query(`CREATE DATABASE "${dbName}"`);
        created = true;
        await options.afterDatabaseCreated?.(dbName);
      }
    } finally {
      await admin.end();
    }
    const appUrl = retarget(appBase);
    await migrate(appUrl, retarget(adminBase));
    db = createDb(appUrl);
    ({ app, ctx } = await createApp({ db, allowedOrigins: options.allowedOrigins }));
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    try { await db?.end(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
    if (created && !options.keep) {
      try { await dropTestDatabase(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
    }
    if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], `Test app setup and cleanup failed for ${dbName}`);
    throw error;
  }

  const call: TestApp['call'] = async (method, url, body, headers = {}, remoteAddress = '127.0.0.1') => {
    const res = await app!.inject({
      method: method as any,
      url,
      payload: body as any,
      headers: body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
      remoteAddress,
    });
    let parsed: any = null;
    try { parsed = JSON.parse(res.body); } catch { /* non-JSON reply */ }
    return { status: res.statusCode, body: parsed, raw: res.body };
  };

  const close = async () => {
    try { ctx!.engine.stopScheduler(); } finally {
      try { await db!.end(); } finally { if (created && !options.keep) await dropTestDatabase(); }
    }
  };

  return { app: app!, ctx: ctx!, db: db!, dbName, fresh: created, call, close };
}

/** Polls GET /api/runs/:id until the run leaves queued/running. */
export async function waitForRun(t: TestApp, runId: string, timeoutMs = 15000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await t.call('GET', `/api/runs/${runId}`);
    if (res.status !== 200) throw new Error(`run ${runId} GET returned ${res.status}`);
    if (!['queued', 'running'].includes(res.body.status)) return res.body;
    if (Date.now() > deadline) throw new Error(`run ${runId} still ${res.body.status} after ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
