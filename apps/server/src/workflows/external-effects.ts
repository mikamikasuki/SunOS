import { createHash } from 'node:crypto';
import { one, rows, tx, type Db, type Queryable } from '../db.js';
import { HttpError } from '../http.js';
import { EffectRejectedError, NotDispatchedError } from '../execution-outcome.js';
import type { NodeContext, NodeResult } from './types.js';

export async function externalIdentity(db: Db, ctx: NodeContext) {
  if (!ctx.runId) return null;
  const root = await one<{ id: string }>(db, `WITH RECURSIVE lineage AS (
    SELECT id,resumed_from FROM workflow_runs WHERE id=$1
    UNION SELECT r.id,r.resumed_from FROM workflow_runs r JOIN lineage l ON l.resumed_from=r.id
  ) SELECT id FROM lineage WHERE resumed_from IS NULL`, [ctx.runId]);
  if (!root) throw new HttpError(409, 'RUN_MISSING', '运行记录已删除或恢复关系无效，未发送外部请求');
  return { rootId: root.id, key: createHash('sha256').update(JSON.stringify(['sunos', root.id, ctx.node.id])).digest('hex') };
}

const uncertain = () => new HttpError(409, 'EXTERNAL_RESULT_UNKNOWN', '动作结果尚未确认，未再次执行。请核对目标服务或本机结果后，在运行记录中选择继续方式');

async function knownResult(db: Queryable, rootId: string, nodeId: string): Promise<NodeResult | null> {
  const step = await one<{ output: unknown }>(db, `WITH RECURSIVE family AS (
    SELECT id FROM workflow_runs WHERE id=$1
    UNION SELECT r.id FROM workflow_runs r JOIN family f ON r.resumed_from=f.id
  ) SELECT s.output FROM workflow_steps s JOIN family f ON f.id=s.run_id
  WHERE s.node_id=$2 AND s.status='succeeded' ORDER BY s.finished_at DESC LIMIT 1`, [rootId, nodeId]);
  return step ? { output: step.output } : null;
}

async function rootFor(db: Queryable, runId: string) {
  const root = await one<{ id: string }>(db, `WITH RECURSIVE lineage AS (
    SELECT id,resumed_from FROM workflow_runs WHERE id=$1
    UNION SELECT r.id,r.resumed_from FROM workflow_runs r JOIN lineage l ON l.resumed_from=r.id
  ) SELECT id FROM lineage WHERE resumed_from IS NULL`, [runId]);
  if (!root) throw new HttpError(404, 'RUN_MISSING', '运行记录不存在');
  return root.id;
}

export async function unresolvedExternalEffects(db: Db, runId: string) {
  const rootId = await rootFor(db, runId);
  const effects = await rows<{ id: string; nodeId: string; state: string }>(db, "SELECT operation_key AS id,node_id AS \"nodeId\",state FROM workflow_external_effects WHERE root_run_id=$1 AND state IN ('dispatched','unknown')", [rootId]);
  const unresolved = [];
  for (const effect of effects) {
    const known = await knownResult(db, rootId, effect.nodeId);
    if (known) await db.query("UPDATE workflow_external_effects SET state='succeeded',result=$2,updated_at=now() WHERE operation_key=$1", [effect.id, JSON.stringify(known)]);
    else unresolved.push(effect);
  }
  return unresolved;
}

export async function resolveExternalEffect(db: Db, runId: string, operationKey: string, resolution: 'completed' | 'retry', output: unknown) {
  return tx(db, async (c) => {
    const rootId = await rootFor(c, runId);
    const effect = await one<{ state: string }>(c, 'SELECT state FROM workflow_external_effects WHERE operation_key=$1 AND root_run_id=$2 FOR UPDATE', [operationKey, rootId]);
    if (!effect) throw new HttpError(404, 'EFFECT_MISSING', '未找到这次外部写入');
    const active = await one(c, `WITH RECURSIVE family AS (
      SELECT id,status FROM workflow_runs WHERE id=$1
      UNION SELECT r.id,r.status FROM workflow_runs r JOIN family f ON r.resumed_from=f.id
    ) SELECT id FROM family WHERE status IN ('queued','running') LIMIT 1`, [rootId]);
    if (active) throw new HttpError(409, 'RUN_ACTIVE', '运行仍在进行，请在结束后核对外部结果');
    if (!['dispatched', 'unknown'].includes(effect.state)) return { resolved: true };
    await c.query('UPDATE workflow_external_effects SET state=$2,result=$3,updated_at=now() WHERE operation_key=$1', [operationKey, resolution === 'completed' ? 'succeeded' : 'retryable', resolution === 'completed' ? JSON.stringify({ output }) : null]);
    return { resolved: true };
  });
}

/** Persist write identity before dispatch; a lost response must never silently become a new write. */
export async function externalAction(db: Db, ctx: NodeContext, request: { url: string; method: string; headers: Record<string, string>; body?: string } | { kind: 'local-code'; code: string; input: unknown }, action: () => Promise<NodeResult>): Promise<NodeResult> {
  if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
  if ('url' in request) {
    try { if (!['http:', 'https:'].includes(new URL(request.url).protocol)) throw new Error(); }
    catch { throw new HttpError(400, 'HTTP_URL_INVALID', '外部写入地址需要有效的 HTTP 或 HTTPS 网址，尚未发送请求'); }
    try { new Request(request.url, { method: request.method, headers: request.headers, body: request.body }); }
    catch { throw new HttpError(400, 'HTTP_REQUEST_INVALID', '请求方式、请求头或内容无效，尚未发送请求'); }
  }
  const identity = await externalIdentity(db, ctx);
  if (!identity) {
    try { return await action(); } catch (error) { if (error instanceof NotDispatchedError || error instanceof EffectRejectedError) throw error.cause; throw uncertain(); }
  }
  const normalized = 'headers' in request ? { ...request, headers: Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]).sort(([a], [b]) => a.localeCompare(b)) } : request;
  const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  const inserted = await one<{ operation_key: string }>(db, `INSERT INTO workflow_external_effects(operation_key,root_run_id,node_id,request_fingerprint,state)
    VALUES ($1,$2,$3,$4,'dispatched') ON CONFLICT DO NOTHING RETURNING operation_key`, [identity.key, identity.rootId, ctx.node.id, fingerprint]);
  if (!inserted) {
    const saved = await one<{ state: string; request_fingerprint: string; result: NodeResult | null }>(db, 'SELECT state,request_fingerprint,result FROM workflow_external_effects WHERE operation_key=$1', [identity.key]);
    // Completion belongs to this logical step, even when a freshly evaluated timestamp has changed.
    if (saved?.state === 'succeeded' && saved.result) return saved.result;
    const known = await knownResult(db, identity.rootId, ctx.node.id);
    if (known) return known;
    if (!saved || saved.request_fingerprint !== fingerprint) throw new HttpError(409, 'EXTERNAL_REQUEST_CHANGED', '这次外部写入的内容与原请求不同，请从新的运行开始，未覆盖原结果');
    if (saved.state !== 'retryable' || !(await one(db, "UPDATE workflow_external_effects SET state='dispatched',updated_at=now() WHERE operation_key=$1 AND state='retryable' RETURNING operation_key", [identity.key]))) throw uncertain();
  }
  if (ctx.signal.aborted) {
    await db.query("UPDATE workflow_external_effects SET state='retryable',updated_at=now() WHERE operation_key=$1", [identity.key]);
    throw new HttpError(499, 'CANCELLED', '运行已取消');
  }
  let result: NodeResult;
  try { result = await action(); }
  catch (error) {
    if (error instanceof NotDispatchedError || error instanceof EffectRejectedError) {
      await db.query("UPDATE workflow_external_effects SET state='retryable',updated_at=now() WHERE operation_key=$1", [identity.key]);
      throw error.cause;
    }
    await db.query("UPDATE workflow_external_effects SET state='unknown',updated_at=now() WHERE operation_key=$1", [identity.key]).catch(() => {});
    throw uncertain();
  }
  // Even if the receipt store temporarily fails, let the engine save the known step result.
  await db.query("UPDATE workflow_external_effects SET state='succeeded',result=$2,updated_at=now() WHERE operation_key=$1", [identity.key, JSON.stringify(result)]).catch(() => {});
  return result;
}
