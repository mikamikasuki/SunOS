/**
 * A separate SunOS for browser checks and trying things out: its own database with demo data, the API on 4411 and the
 * web app on 4400. The user's database and the server on 4311 are never touched.
 *
 *   node --env-file=.env --import tsx scripts/sandbox.ts            keeps its data between restarts
 *   node --env-file=.env --import tsx scripts/sandbox.ts --reset    starts over from fresh demo data
 *   node --env-file=.env --import tsx scripts/sandbox.ts --temp     a throwaway database, dropped on exit
 *
 * The data used to be dropped on every exit, so maps and other things generated in the sandbox were lost whenever it
 * restarted (2026-11-13). The kept database is SUNOS_SANDBOX_DB (sunos_sandbox_dev).
 *
 * Ports: SUNOS_SANDBOX_API_PORT (4411), SUNOS_SANDBOX_WEB_PORT (4400); a second sandbox beside a running one also needs
 * its own SUNOS_SANDBOX_WEB_DIST (.next-sandbox). App model calls use Claude Code CLI,
 * claude-haiku-5-5, effort low.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { setupTestApp } from '../tests/server/helpers.js';
import { seedSandbox } from './sandbox-seed.js';

const apiPort = Number(process.env.SUNOS_SANDBOX_API_PORT ?? 4411);
const webPort = Number(process.env.SUNOS_SANDBOX_WEB_PORT ?? 4400);
if ([apiPort, webPort].includes(4311) || [apiPort, webPort].includes(4300)) throw new Error('沙盒不能使用正式服务的端口 4311 / 4300');

const temp = process.argv.includes('--temp');
const dbName = process.env.SUNOS_SANDBOX_DB ?? 'sunos_sandbox_dev';
if (!/^sunos_sandbox[a-z0-9_]*$/.test(dbName)) throw new Error(`沙盒数据库名必须以 sunos_sandbox 开头：${dbName}`);

if (!temp && process.argv.includes('--reset')) {
  const admin = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL });
  await admin.connect();
  try {
    await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()', [dbName]);
    await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    console.log(`已清空沙盒数据库 ${dbName}`);
  } finally { await admin.end(); }
}

const origins = [`http://127.0.0.1:${webPort}`, `http://localhost:${webPort}`];
const t = temp
  ? await setupTestApp({ prefix: 'sunos_sandbox', allowedOrigins: origins })
  : await setupTestApp({ dbName, keep: true, allowedOrigins: origins });
let web: ReturnType<typeof spawn> | null = null;
let closing = false;
const close = async (code = 0) => {
  if (closing) return;
  closing = true;
  try { if (web?.pid) process.kill(-web.pid, 'SIGTERM'); } catch { /* already gone */ }
  try { await t.app.close(); } finally { await t.close(); }
  console.log(temp ? `沙盒已关闭，临时库 ${t.dbName} 已删除` : `沙盒已关闭，数据保留在 ${t.dbName}（加 --reset 可以重新开始）`);
  process.exit(code);
};
process.on('SIGINT', () => void close());
process.on('SIGTERM', () => void close());

/**
 * Work cut off by the last stop cannot resume mid-step: mark it the way apps/server/src/main.ts does for the real
 * server, so the UI shows 「继续生成」 instead of spinning forever. Kept in step with main.ts by hand.
 */
async function recoverInterrupted() {
  await t.db.query("UPDATE workflow_runs SET status='failed', error='服务重启，运行被中断', finished_at=now() WHERE status IN ('queued','running')");
  await t.db.query("UPDATE workflow_steps SET status='failed', error='服务重启，运行被中断', finished_at=now() WHERE status='running'");
  await t.db.query(`UPDATE maps SET meta = jsonb_set(meta, '{generation}', meta->'generation' || '{"status":"failed","error":"服务重启，生成被中断。点「继续生成」会从中断的地方接着做。"}'::jsonb)
    WHERE meta->'generation'->>'status' = 'running'`);
}

/**
 * The web dev server. Its Turbopack cache under .next-sandbox sometimes loses a file and the server exits
 * (「Unable to open static sorted file」, several times on 2026-11-12/13), which used to take the whole sandbox down.
 * Now the cache is cleared and the web server started again, up to 3 times in 10 minutes; the API keeps running.
 */
const webRestarts: number[] = [];
function startWeb() {
  web = spawn(process.execPath, ['scripts/web-server.mjs', '--dev', '--port', String(webPort)], {
    stdio: 'inherit', detached: true,
    env: { ...process.env, SUNOS_API_ORIGIN: `http://127.0.0.1:${apiPort}`, SUNOS_WEB_DIST: process.env.SUNOS_SANDBOX_WEB_DIST ?? '.next-sandbox' },
  });
  web.on('exit', (code) => {
    if (closing) return;
    const now = Date.now();
    while (webRestarts.length && now - webRestarts[0] > 600_000) webRestarts.shift();
    if (webRestarts.length >= 3) { console.error('沙盒前端 10 分钟内退出 3 次，不再自动重启'); void close(code ?? 1); return; }
    webRestarts.push(now);
    console.error(`沙盒前端退出（${code}），清掉编译缓存后重新启动；API 和数据不受影响`);
    rmSync(resolve('apps/web/.next-sandbox/dev/cache'), { recursive: true, force: true });
    startWeb();
  });
}

try {
  if (t.fresh) await seedSandbox(t);
  else await recoverInterrupted();
  await t.app.listen({ port: apiPort, host: '127.0.0.1' });
  console.log(`沙盒 API: http://127.0.0.1:${apiPort}（${temp ? '临时库' : t.fresh ? '新建并写入示例数据' : '沿用已有数据'} ${t.dbName}）`);
  if (!process.argv.includes('--api-only')) startWeb();
} catch (error) {
  console.error((error as Error).message);
  await close(1);
}
