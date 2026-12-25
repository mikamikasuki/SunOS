import { z } from 'zod';
import { resolveExternalEffect, unresolvedExternalEffects } from '../workflows/external-effects.js';
import { one, rows } from '../db.js';
import { HttpError, idParam, modelRef, notFound, parse, uuid, type Route } from '../http.js';
import { clarifyWorkflow, composeWorkflow, withAnswers } from '../workflows/composer.js';
import { checkWorkflowBudget, validCron, type WorkflowRow } from '../workflows/engine.js';
import { templates as coreTemplates } from '../workflows/templates.js';
import { exploreTemplates } from '../workflows/explore-templates.js';
import { setWorkflowEnabled } from '../workflows/enable.js';
import { flowSuggestions } from '../workflows/suggest.js';
import { packTemplates } from '../domains/registry.js';

const templates = [...coreTemplates, ...exploreTemplates, ...packTemplates()];


const graphSchema = z.object({
  nodes: z.array(z.object({
    id: z.string().min(1).max(40), type: z.string().min(1), name: z.string().min(1).max(60),
    position: z.object({ x: z.number(), y: z.number() }), config: z.record(z.string(), z.any()).default({}),
    retries: z.number().int().min(0).max(3).optional(), onError: z.enum(['stop', 'continue']).optional(),
  })).max(60),
  edges: z.array(z.object({ id: z.string().min(1), source: z.string(), target: z.string(), sourceHandle: z.string().nullable().optional() })).max(200),
}).superRefine((graph, ctx) => {
  for (const node of graph.nodes) if (node.id === 'input') ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['nodes'], message: '节点 ID「input」是输入作用域的保留名称，请更换' });
});
const triggerSchema = z.object({ type: z.enum(['manual', 'schedule']), cron: z.string().max(100).optional(), timezone: z.string().max(60).optional() });
const inputsSchema = z.array(z.object({
  key: z.string().regex(/^[a-zA-Z_]\w*$/), label: z.string().min(1).max(60), type: z.enum(['text', 'textarea', 'url', 'number', 'map']),
  default: z.string().max(5000).optional(), required: z.boolean().optional(),
})).max(20).refine((inputs) => new Set(inputs.map((input) => input.key)).size === inputs.length, '流程输入的引用名不能重复');

const workflowInput = z.object({
  name: z.string().min(1).max(80), description: z.string().max(2000).default(''), icon: z.string().max(40).default('workflow'),
  graph: graphSchema, trigger: triggerSchema.default({ type: 'manual' }), inputs: inputsSchema.default([]), enabled: z.boolean().default(false),
});

function toWorkflow(w: WorkflowRow & { revision?: string; last_status?: string | null; run_count?: number; map_title?: string | null }) {
  return {
    revision: w.revision,
    role: w.role ?? 'automation', mapId: w.map_id ?? null, mapTitle: w.map_title ?? null, scout: w.scout ?? {},
    id: w.id, name: w.name, description: w.description, icon: w.icon, graph: w.graph, trigger: w.trigger, inputs: w.inputs, enabled: w.enabled,
    templateId: w.template_id, lastRunAt: w.last_run_at, nextRunAt: w.next_run_at, lastStatus: w.last_status ?? null, runCount: w.run_count ?? 0,
    createdAt: w.created_at, updatedAt: w.updated_at,
  };
}

function toRun(r: any) {
  return { id: r.id, workflowId: r.workflow_id, workflowName: r.workflow_name, status: r.status, trigger: r.trigger, input: r.input, output: r.output, error: r.error, usage: r.usage, startedAt: r.started_at, finishedAt: r.finished_at, createdAt: r.created_at };
}

export const workflowRoutes: Route = (app, { db, ai, engine }) => {
  const checkTrigger = (trigger: z.infer<typeof triggerSchema>) => {
    if (trigger.type === 'schedule' && (!trigger.cron || !validCron(trigger.cron, trigger.timezone))) throw new HttpError(400, 'INVALID_CRON', 'Cron 表达式无效');
  };

  /** 适合你的流程: built-in flows worth switching on, from rules over the person's records (workflows/suggest.ts). */
  app.get('/api/workflows/suggestions', async () => ({ items: await flowSuggestions(db) }));

  app.get('/api/workflows/catalog', async () => ({ nodes: engine.catalog(), templates: templates.map(({ graph, ...t }) => ({ ...t, nodeCount: graph.nodes.length, nodeTypes: [...new Set(graph.nodes.map((n) => n.type))] })) }));

  app.get('/api/workflows', async () => {
    const items = await rows<WorkflowRow & { last_status: string | null; run_count: number; last_run_id: string | null; cost_30d: number | null; unpriced_steps_30d: number }>(db, `
      SELECT w.*, (SELECT status FROM workflow_runs r WHERE r.workflow_id=w.id ORDER BY created_at DESC LIMIT 1) AS last_status,
             (SELECT id FROM workflow_runs r WHERE r.workflow_id=w.id AND r.status='succeeded' ORDER BY created_at DESC LIMIT 1) AS last_run_id,
             (SELECT sum((r.usage->>'costUsd')::float) FROM workflow_runs r WHERE r.workflow_id=w.id AND r.created_at > now() - interval '30 days' AND r.usage->>'costUsd' IS NOT NULL) AS cost_30d,
             (SELECT count(*)::int FROM workflow_steps s JOIN workflow_runs r ON r.id=s.run_id WHERE r.workflow_id=w.id AND r.created_at > now() - interval '30 days' AND (COALESCE((s.usage->>'inputTokens')::int, 0) + COALESCE((s.usage->>'outputTokens')::int, 0)) > 0 AND s.usage->>'costUsd' IS NULL AND s.usage->>'costSource' IS DISTINCT FROM 'local') AS unpriced_steps_30d,
             (SELECT count(*)::int FROM workflow_runs r WHERE r.workflow_id=w.id) AS run_count, m.title AS map_title
      FROM workflows w LEFT JOIN maps m ON m.id = w.map_id ORDER BY w.updated_at DESC`);
    // What the last successful run actually did, from its action steps, so a card says whether the automation is
    // earning its keep (「添加 5 条待办 · 发到收件箱」) instead of only 「成功」.
    const runIds = items.map((w) => w.last_run_id).filter((x): x is string => Boolean(x));
    const steps = runIds.length ? await rows<{ run_id: string; node_type: string; output: any }>(db, "SELECT run_id, node_type, output FROM workflow_steps WHERE run_id = ANY($1::uuid[]) AND status='succeeded' AND node_type IN ('tasks','inbox','journal','map_nodes','map_update','webhook')", [runIds]) : [];
    const outcome = (runId: string | null) => {
      if (!runId) return null;
      const mine = steps.filter((s) => s.run_id === runId);
      const parts: string[] = [];
      const tasks = mine.filter((s) => s.node_type === 'tasks').reduce((n, s) => n + (Number(s.output?.count) || 0), 0);
      if (tasks) parts.push(`添加 ${tasks} 条待办`);
      if (mine.some((s) => s.node_type === 'inbox')) parts.push('发到收件箱');
      if (mine.some((s) => s.node_type === 'journal')) parts.push('写入日记');
      if (mine.some((s) => s.node_type === 'map_nodes' || s.node_type === 'map_update')) parts.push('更新地图');
      if (mine.some((s) => s.node_type === 'webhook')) parts.push('通知外部服务');
      return parts.length ? parts.join(' · ') : null;
    };
    return { items: items.map((w) => ({ ...toWorkflow(w), lastOutcome: outcome(w.last_run_id), cost30d: w.cost_30d == null ? null : Math.round(w.cost_30d * 10000) / 10000, unpricedSteps30d: w.unpriced_steps_30d })) };
  });

  app.post('/api/workflows', async (req) => {
    checkWorkflowBudget(req.body);
    const body = req.body as { templateId?: string } | undefined;
    if (body?.templateId) {
      const template = templates.find((t) => t.id === body.templateId);
      if (!template) throw notFound('模板');
      const row = await one<WorkflowRow>(db, 'INSERT INTO workflows(name,description,icon,graph,trigger,inputs,template_id,enabled) VALUES ($1,$2,$3,$4,$5,$6,$7,false) RETURNING *',
        [template.name, template.description, template.icon, JSON.stringify(template.graph), JSON.stringify(template.trigger), JSON.stringify(template.inputs), template.id]);
      return toWorkflow(row!);
    }
    const input = parse(workflowInput, req.body);
    checkTrigger(input.trigger);
    const issues = engine.validate(input.graph, { mapId: null });
    if (input.enabled && issues.length) throw new HttpError(400, 'WORKFLOW_INVALID', `请先修复问题再启用：${issues[0].message}`);
    const row = await one<WorkflowRow>(db, 'INSERT INTO workflows(name,description,icon,graph,trigger,inputs,enabled) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [input.name, input.description, input.icon, JSON.stringify(input.graph), JSON.stringify(input.trigger), JSON.stringify(input.inputs), input.enabled]);
    let scheduled: WorkflowRow | null;
    try {
      await engine.schedule(row!);
      scheduled = await one<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=$1', [row!.id]);
      if (!scheduled) throw notFound('工作流');
    } catch (error) {
      if (!input.enabled || input.trigger.type !== 'schedule') throw error;
      // A new scheduled workflow is not usable until its plan is persisted and
      // confirmed. Roll it back so a client retry cannot leave a second enabled plan.
      engine.unschedule(row!.id);
      try {
        await db.query('DELETE FROM workflows WHERE id=$1', [row!.id]);
      } catch (cleanupError) {
        console.error('定时工作流创建失败后的回滚待处理', { workflowId: row!.id, code: (cleanupError as { code?: string } | null)?.code });
        await db.query('UPDATE workflows SET enabled=false,next_run_at=NULL WHERE id=$1', [row!.id]).catch(() => {});
      }
      throw error;
    }
    return { ...toWorkflow(scheduled), issues, warnings: engine.lint(input.graph, input.inputs) };
  });

  app.post('/api/workflows/compose', async (req) => {
    checkWorkflowBudget(req.body);
    const input = parse(z.object({ description: z.string().min(4).max(4000), model: modelRef.nullable().optional(),
      // ask: check for missing essentials first and return questions instead of guessing; answers: the replies to them.
      ask: z.boolean().default(false), answers: z.array(z.object({ label: z.string().max(80), value: z.string().max(500) })).max(5).optional() }), req.body);
    if (input.ask && !input.answers) {
      const ask = await clarifyWorkflow(ai, input.description, input.model);
      if (ask) return { ask };
    }
    const draft = await composeWorkflow(ai, engine, withAnswers(input.description, input.answers ?? []), input.model);
    if (draft.graph.nodes.some((node) => node.id === 'input')) {
      throw new HttpError(400, 'WORKFLOW_INVALID', '节点 ID「input」是输入作用域的保留名称，请更换');
    }
    const row = await one<WorkflowRow>(db, "INSERT INTO workflows(name,description,icon,graph,trigger,inputs,enabled) VALUES ($1,$2,'sparkles',$3,$4,$5,false) RETURNING *",
      [draft.name.slice(0, 80), draft.description, JSON.stringify(draft.graph), JSON.stringify(draft.trigger), JSON.stringify(draft.inputs)]);
    return { ...toWorkflow(row!), issues: engine.validate(row!.graph, { mapId: row!.map_id }), warnings: engine.lint(row!.graph, row!.inputs) };
  });

  app.get('/api/workflows/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const row = await one<WorkflowRow & { revision: string; map_title: string | null }>(db, 'SELECT w.*, EXTRACT(EPOCH FROM w.updated_at)::text AS revision, m.title AS map_title FROM workflows w LEFT JOIN maps m ON m.id=w.map_id WHERE w.id=$1', [id]);
    if (!row) throw notFound('工作流');
    return { ...toWorkflow(row), issues: engine.validate(row.graph, { mapId: row.map_id }), warnings: engine.lint(row.graph, row.inputs) };
  });

  app.put('/api/workflows/:id', async (req) => {
    checkWorkflowBudget(req.body);
    const { id } = parse(idParam, req.params);
    const input = parse(workflowInput.extend({ expectedRevision: z.string().optional() }), req.body);
    checkTrigger(input.trigger);
    const binding = await one<{ map_id: string | null }>(db, 'SELECT map_id FROM workflows WHERE id=$1', [id]);
    if (!binding) throw notFound('工作流');
    const issues = engine.validate(input.graph, { mapId: binding.map_id });
    // An invalid graph cannot stay scheduled; saving still succeeds so edits are never lost.
    const enabled = input.enabled && !issues.length && input.trigger.type === 'schedule';
    const row = await one<WorkflowRow & { revision: string }>(db, 'UPDATE workflows SET name=$2, description=$3, icon=$4, graph=$5, trigger=$6, inputs=$7, enabled=$8, updated_at=clock_timestamp() WHERE id=$1 AND ($9::text IS NULL OR EXTRACT(EPOCH FROM updated_at)::text=$9::text) RETURNING *, EXTRACT(EPOCH FROM updated_at)::text AS revision',
      [id, input.name, input.description, input.icon, JSON.stringify(input.graph), JSON.stringify(input.trigger), JSON.stringify(input.inputs), enabled, input.expectedRevision ?? null]);
    if (!row) {
      if (await one(db, 'SELECT id FROM workflows WHERE id=$1', [id])) throw new HttpError(409, 'WORKFLOW_CONFLICT', '流程已有新修改，你的草稿仍保留');
      throw notFound('工作流');
    }
    await engine.schedule(row);
    const scheduled = await one<{ next_run_at: string | null }>(db, 'SELECT next_run_at FROM workflows WHERE id=$1', [id]);
    return { ...toWorkflow({ ...row, next_run_at: scheduled?.next_run_at ?? row.next_run_at }), issues, warnings: engine.lint(input.graph, input.inputs), autoDisabled: input.enabled && !enabled };
  });

  app.patch('/api/workflows/:id/enabled', async (req) => {
    const { id } = parse(idParam, req.params);
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    return toWorkflow(await setWorkflowEnabled(db, engine, id, enabled));
  });

  app.post('/api/workflows/:id/duplicate', async (req) => {
    const { id } = parse(idParam, req.params);
    const original = await one<{ name: string }>(db, 'SELECT name FROM workflows WHERE id=$1', [id]);
    if (!original) throw notFound('工作流');
    const name = `${original.name.slice(0, 77).replace(/[\uD800-\uDBFF]$/, '')} 副本`;
    const row = await one<WorkflowRow>(db, "INSERT INTO workflows(name,description,icon,graph,trigger,inputs,template_id,map_id,role,scout) SELECT $2, description, icon, graph, trigger, inputs, template_id, map_id, role, scout FROM workflows WHERE id=$1 RETURNING *", [id, name]);
    if (!row) throw notFound('工作流');
    return toWorkflow(row);
  });

  app.delete('/api/workflows/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await engine.removeWorkflow(id);
    return { ok: true };
  });

  app.post('/api/workflows/:id/run', async (req) => {
    checkWorkflowBudget(req.body);
    const { id } = parse(idParam, req.params);
    const { input } = parse(z.object({ input: z.record(z.string(), z.unknown()).default({}) }), req.body ?? {});
    const runId = await engine.start(id, { input, trigger: 'manual' });
    return { runId };
  });

  app.post('/api/workflows/:id/test-node', async (req) => {
    checkWorkflowBudget(req.body);
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ graph: graphSchema, nodeId: z.string(), input: z.record(z.string(), z.unknown()).default({}) }), req.body);
    return engine.testNode(id, input.graph, input.nodeId, input.input);
  });

  /**
   * Run history in pages of 50, newest first. Both lists used to return every run ever made (the all-runs view is
   * refreshed every 5 seconds), so they grew with every scheduled run.
   */
  const runPage = async (filter: { workflowId?: string }, cursor: string | undefined) => {
    const pageSize = 50;
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (filter.workflowId) { values.push(filter.workflowId); conditions.push(`r.workflow_id=$${values.length}`); }
    if (cursor) {
      const parsed = (() => { try { return z.object({ createdAt: z.string().min(1).max(64).refine((v) => Number.isFinite(Date.parse(v))), id: uuid }).safeParse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))); } catch { return null; } })();
      if (!parsed?.success) throw new HttpError(400, 'INVALID_CURSOR', '运行记录翻页位置无效，请重新加载');
      values.push(parsed.data.createdAt, parsed.data.id);
      conditions.push(`(r.created_at, r.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
    }
    values.push(pageSize + 1);
    const items = await rows<any>(db, `SELECT r.id, r.workflow_id, COALESCE(r.workflow_name, w.name) AS workflow_name, r.status, r.trigger, r.error, r.usage, r.started_at, r.finished_at, r.created_at, r.created_at::text AS cursor_created_at, r.input
      FROM workflow_runs r LEFT JOIN workflows w ON w.id=r.workflow_id ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''} ORDER BY r.created_at DESC, r.id DESC LIMIT $${values.length}`, values);
    const page = items.slice(0, pageSize);
    const last = page.at(-1);
    return { items: page.map(toRun), nextCursor: items.length > pageSize && last ? Buffer.from(JSON.stringify({ createdAt: last.cursor_created_at, id: last.id })).toString('base64url') : null };
  };

  app.get('/api/workflows/:id/runs', async (req) => {
    const { id } = parse(idParam, req.params);
    await engine.reconcileFailures();
    return runPage({ workflowId: id }, (req.query as { cursor?: string }).cursor);
  });

  app.get('/api/runs', async (req) => {
    await engine.reconcileFailures();
    return runPage({}, (req.query as { cursor?: string }).cursor);
  });

  app.get('/api/runs/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await engine.reconcileFailures(id);
    const run = await one(db, 'SELECT r.*, COALESCE(r.workflow_name, w.name) AS workflow_name FROM workflow_runs r LEFT JOIN workflows w ON w.id=r.workflow_id WHERE r.id=$1', [id]);
    if (!run) throw notFound('运行记录');
    const steps = await rows(db, 'SELECT id, node_id AS "nodeId", node_type AS "nodeType", status, output, error, usage, started_at AS "startedAt", finished_at AS "finishedAt" FROM workflow_steps WHERE run_id=$1 ORDER BY started_at', [id]);
    return { ...toRun(run), graph: (run as any).graph, steps, externalEffects: await unresolvedExternalEffects(db, id) };
  });

  app.post('/api/runs/:id/effects/:key/resolve', async (req) => {
    const { id, key } = parse(z.object({ id: uuid, key: z.string().regex(/^[a-f0-9]{64}$/) }), req.params);
    const input = parse(z.object({ resolution: z.enum(['completed', 'retry']), output: z.unknown().default({}) }), req.body);
    return resolveExternalEffect(db, id, key, input.resolution, input.output);
  });

  app.post('/api/runs/:id/resume', async (req) => engine.resume(parse(idParam, req.params).id));

  /** Answer a run waiting at an ask_user or approve step; the run continues in a new run. */
  app.post('/api/runs/:id/answer', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ nodeId: z.string().min(1).max(80), values: z.record(z.string().max(20), z.string().max(2000)).optional(), approved: z.boolean().optional(), comment: z.string().max(2000).optional() }), req.body);
    return engine.answer(id, input.nodeId, input);
  });

  app.post('/api/runs/:id/cancel', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const cancelled = engine.cancel(id);
    if (!cancelled) await db.query("UPDATE workflow_runs SET status='cancelled', error='运行已取消', finished_at=now() WHERE id=$1 AND status IN ('queued','running')", [id]);
    return { ok: true };
  });
};
