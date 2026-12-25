import { one, tx, type Db, type Queryable } from '../db.js';
import { HttpError } from '../http.js';
import type { NodeContext, NodeResult } from './types.js';

async function actionKey(db: Queryable, ctx: NodeContext) {
  if (!ctx.runId) return null;
  const root = await one<{ id: string }>(db, `WITH RECURSIVE lineage AS (
    SELECT id,resumed_from FROM workflow_runs WHERE id=$1
    UNION SELECT r.id,r.resumed_from FROM workflow_runs r JOIN lineage l ON l.resumed_from=r.id
  ) SELECT id FROM lineage WHERE resumed_from IS NULL`, [ctx.runId]);
  if (!root) throw new HttpError(409, 'RUN_MISSING', '运行记录已删除或恢复关系无效，未执行动作');
  return JSON.stringify([root.id, ctx.node.id]);
}

/** Check committed results before doing expensive preparation outside a transaction. */
export async function localActionResult(db: Db, ctx: NodeContext): Promise<NodeResult | undefined> {
  const key = await actionKey(db, ctx);
  if (!key) return undefined;
  return (await one<{ output: NodeResult }>(db, 'SELECT output FROM workflow_local_effects WHERE operation_key=$1', [key]))?.output;
}

/** Commit a local action and its reusable output together, including across continuation runs. */
export async function localAction(db: Db, ctx: NodeContext, action: (c: Queryable) => Promise<NodeResult>): Promise<NodeResult> {
  return tx(db, async (c) => {
    if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
    const key = await actionKey(c, ctx);
    if (key) {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
      if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
      const saved = await one<{ output: NodeResult }>(c, 'SELECT output FROM workflow_local_effects WHERE operation_key=$1', [key]);
      if (saved) return saved.output;
    }
    if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
    const result = await action(c);
    if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
    if (key) await c.query('INSERT INTO workflow_local_effects(operation_key,output) VALUES ($1,$2)', [key, JSON.stringify(result)]);
    // Cancellation during receipt storage still rolls back the action and its receipt together.
    if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
    return result;
  }, undefined, () => {
    if (ctx.signal.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
  });
}

