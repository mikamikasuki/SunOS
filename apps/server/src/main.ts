import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { claudeModels, codexModels } from './ai/providers.js';
import { createApp } from './app.js';
import { createDb, migrate, one, tx } from './db.js';
import { cancelAllMapJobs } from './maps/generation.js';
import { seedDefaultModels } from './model-defaults.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is required');
const port = Number(process.env.SUNOS_SERVER_PORT ?? 4311);
const host = process.env.SUNOS_SERVER_HOST ?? '127.0.0.1';

await migrate(databaseUrl, process.env.MIGRATION_DATABASE_URL);
const db = createDb(databaseUrl);
// Claim this database before changing interruption state or starting its scheduler.
const runtimeOwner = new pg.Client({ connectionString: databaseUrl });
let releasingRuntimeOwner = false;
let runtimeOwnerLost = false;
const onRuntimeOwnerLost = () => {
  if (releasingRuntimeOwner || runtimeOwnerLost) return;
  runtimeOwnerLost = true;
  console.error('数据库运行所有权连接中断，正在关闭当前服务');
  process.kill(process.pid, 'SIGTERM');
};
runtimeOwner.on('error', onRuntimeOwnerLost);
runtimeOwner.on('end', onRuntimeOwnerLost);
const releaseRuntimeOwner = async () => {
  releasingRuntimeOwner = true;
  await runtimeOwner.end();
};
await runtimeOwner.connect();
const ownership = await runtimeOwner.query("SELECT pg_try_advisory_lock(hashtext('sunos:runtime-owner')) AS locked");
if (!ownership.rows[0]?.locked) {
  await releaseRuntimeOwner();
  await db.end();
  throw new Error('这份数据库已有 SunOS 服务运行，请连接现有服务或先关闭它');
}

function claudeAvailable() {
  try { execFileSync(process.env.SUNOS_CLAUDE_EXECUTABLE || 'claude', ['--version'], { stdio: 'ignore', timeout: 10_000 }); return true; } catch { return false; }
}
function codexAvailable() {
  try { execFileSync(process.env.SUNOS_CODEX_EXECUTABLE || 'codex', ['login', 'status'], { stdio: 'ignore', timeout: 10_000 }); return true; } catch { return false; }
}

// First run: register the providers that can work without any configuration.
const deletedProviders = (await one<{ value: Record<string, boolean> }>(db, "SELECT value FROM settings WHERE key='deleted-providers'"))?.value ?? {};
const seeded = await one<{ n: number }>(db, 'SELECT count(*)::int n FROM providers');
if (!seeded?.n) {
  if (!deletedProviders.ollama) await db.query("INSERT INTO providers(id,kind,name,location,base_url,models) VALUES ('ollama','ollama','Ollama（本机）','local','http://127.0.0.1:11434','[]') ON CONFLICT DO NOTHING");
  const hasClaude = claudeAvailable();
  if (!deletedProviders['claude-cli']) await db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,$2) ON CONFLICT DO NOTHING", [JSON.stringify(claudeModels), hasClaude]);
  if (!deletedProviders.anthropic) await db.query("INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ('anthropic','anthropic','Anthropic API','remote',NULL,$1,false) ON CONFLICT DO NOTHING", [JSON.stringify(claudeModels)]);
  if (hasClaude && !deletedProviders['claude-cli']) {
    await db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT DO NOTHING", [JSON.stringify({ default: { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' }, features: {} })]);
  }
}

const hasCodex = codexAvailable();
await tx(db, async (c) => {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('sunos:provider-bootstrap'))");
  const tombstones = (await one<{ value: Record<string, boolean> | null }>(c, "SELECT value FROM settings WHERE key='deleted-providers'"))?.value;
  if (!tombstones?.['codex-cli']) await c.query("INSERT INTO providers(id,kind,name,location,base_url,models,enabled) VALUES ('codex-cli','codex_cli','Codex CLI','remote',NULL,$1,$2) ON CONFLICT DO NOTHING", [JSON.stringify(codexModels), hasCodex]);
  if (hasCodex && await one(c, "SELECT id FROM providers WHERE id='codex-cli' AND kind='codex_cli' AND enabled")) {
    await seedDefaultModels(c, true, 'codex-cli', 'gpt-6.1-sol');
  }
});

// Runs interrupted by a restart cannot resume mid-node; mark them so the UI does not spin forever.
await db.query("UPDATE workflow_runs SET status='failed', error='服务重启，运行被中断', finished_at=now() WHERE status IN ('queued','running')");
await db.query("UPDATE workflow_steps SET status='failed', error='服务重启，运行被中断', finished_at=now() WHERE status='running'");
await db.query(`UPDATE maps SET meta = jsonb_set(meta, '{generation}', meta->'generation' || '{"status":"failed","error":"服务重启，生成被中断。点「继续生成」会从中断的地方接着做。"}'::jsonb)
  WHERE meta->'generation'->>'status' = 'running'`);

const { app, ctx } = await createApp({ db, allowedOrigins: process.env.SUNOS_ALLOWED_ORIGINS?.split(',') });
await ctx.engine.startScheduler();
await app.listen({ port, host });
console.log(`SunOS server listening on http://${host}:${port}`);

let closing = false;
let shutdownFailed = false;
async function shutdownStep(label: string, action: () => unknown | Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    shutdownFailed = true;
    console.error(`关闭服务时${label}失败`, error);
  }
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    let closed: Promise<void> | undefined;
    await shutdownStep('AI 提供方关闭', () => ctx.ai.shutdown());
    try {
      closed = app.close();
    } catch (error) {
      shutdownFailed = true;
      console.error('关闭服务时停止 HTTP 监听失败', error);
    }
    try {
      await shutdownStep('工作流引擎收敛', () => ctx.engine.shutdown());
      await shutdownStep('等待 HTTP 请求结束', async () => { if (closed) await closed; });
      // Requests that were already preparing a run can finish registering it while HTTP drains.
      await shutdownStep('工作流引擎二次收敛', () => ctx.engine.shutdown());
      await shutdownStep('地图任务取消', () => cancelAllMapJobs(db));
      await shutdownStep('数据库连接池关闭', () => db.end());
    } finally {
      try {
        await releaseRuntimeOwner();
      } catch (error) {
        shutdownFailed = true;
        console.error('关闭服务时释放数据库运行所有权失败', error);
      } finally {
        // Do not leave a live process running after releasing its singleton lock.
        process.exit(shutdownFailed ? 1 : 0);
      }
    }
  });
}
