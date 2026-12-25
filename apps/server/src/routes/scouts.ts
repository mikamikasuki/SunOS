import { z } from 'zod';
import { one, rows, type Queryable } from '../db.js';
import { HttpError, idParam, notFound, parse, uuid, type Route } from '../http.js';
import type { MapRow } from '../maps/service.js';
import { validCron, type WorkflowEngine, type WorkflowRow } from '../workflows/engine.js';
import { scoutTemplates } from '../workflows/scouts.js';

export interface ScoutCreate { templateId: string; focusNodeId?: string | null; mission?: string; name?: string; schedule?: string | null }

/** Creates a scout workflow on a map from a template. Shared by the API and the assistant. */
export async function createScout(db: Queryable, engine: WorkflowEngine, mapId: string, input: ScoutCreate, connectSchedule = true) {
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [mapId]);
  if (!map) throw notFound('地图');
  const template = scoutTemplates.find((t) => t.id === input.templateId);
  if (!template) throw notFound('斥候类型');
  let focusTitle: string | null = null;
  if (input.focusNodeId) {
    const node = await one<{ title: string }>(db, 'SELECT title FROM map_nodes WHERE id=$1 AND map_id=$2', [input.focusNodeId, mapId]);
    if (!node) throw notFound('关注的节点');
    focusTitle = node.title;
  } else if (template.needsFocus) {
    throw new HttpError(400, 'FOCUS_REQUIRED', `「${template.name}」需要先选一个要深挖的节点`);
  }
  const schedule = input.schedule === undefined ? template.trigger : input.schedule ? { type: 'schedule' as const, cron: input.schedule } : { type: 'manual' as const };
  if (schedule.type === 'schedule' && (!schedule.cron || !validCron(schedule.cron))) throw new HttpError(400, 'INVALID_CRON', '运行时间设置无效');
  const name = input.name || `${template.name}${focusTitle ? ` · ${focusTitle}` : ''}`;
  const row = await one<WorkflowRow>(db,
    `INSERT INTO workflows(name,description,icon,graph,trigger,inputs,template_id,enabled,map_id,role,scout)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'scout',$10) RETURNING *`,
    [name.slice(0, 80), template.description, template.icon, JSON.stringify(template.graph), JSON.stringify(schedule), JSON.stringify(template.inputs), `scout:${template.id}`,
      schedule.type === 'schedule', mapId, JSON.stringify({ mission: input.mission ?? '', focusNodeId: input.focusNodeId ?? null, templateId: template.id })]);
  if (!connectSchedule) return row!;
  await engine.schedule(row!);
  return (await one<WorkflowRow>(db, 'SELECT * FROM workflows WHERE id=$1', [row!.id]))!;
}

export async function listScouts(db: Queryable, mapId: string) {
  const items = await rows<WorkflowRow & { last_status: string | null; last_error: string | null; last_run_id: string | null; last_finished: string | null; focus_title: string | null; report_id: string | null; report_title: string | null; report_body: string | null; found: number }>(db, `
    SELECT w.*, r.status AS last_status, r.error AS last_error, r.id AS last_run_id, r.finished_at AS last_finished,
           n.title AS focus_title, i.id AS report_id, i.title AS report_title, i.body AS report_body,
           (SELECT count(*)::int FROM map_nodes m WHERE m.map_id = w.map_id AND m.data->'source'->>'scoutId' = w.id::text) AS found
    FROM workflows w
    LEFT JOIN LATERAL (SELECT * FROM workflow_runs WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) r ON true
    LEFT JOIN map_nodes n ON n.id::text = w.scout->>'focusNodeId' AND n.map_id=w.map_id
    LEFT JOIN LATERAL (SELECT * FROM inbox_items WHERE workflow_id = w.id ORDER BY created_at DESC LIMIT 1) i ON true
    WHERE w.map_id = $1 AND w.role = 'scout' ORDER BY w.created_at`, [mapId]);
  return items.map((w) => ({
    id: w.id, name: w.name, description: w.description, icon: w.icon, templateId: w.scout.templateId ?? null, mission: w.scout.mission ?? '',
    focusNodeId: w.scout.focusNodeId ?? null, focusTitle: w.focus_title, trigger: w.trigger, enabled: w.enabled, nextRunAt: w.next_run_at, lastRunAt: w.last_run_at,
    lastRun: w.last_run_id ? { id: w.last_run_id, status: w.last_status, error: w.last_error, finishedAt: w.last_finished } : null,
    lastReport: w.report_id ? { id: w.report_id, title: w.report_title, excerpt: (w.report_body ?? '').slice(0, 600) } : null,
    found: w.found, steps: Array.isArray(w.graph?.nodes) ? w.graph.nodes.length : 0,
  }));
}

export const scoutRoutes: Route = (app, { db, engine }) => {
  app.get('/api/scouts/templates', async () => ({ items: scoutTemplates.map(({ graph, ...t }) => ({ ...t, steps: graph.nodes.filter((n) => n.type !== 'trigger').map((n) => n.name) })) }));

  app.get('/api/maps/:id/scouts', async (req) => ({ items: await listScouts(db, parse(idParam, req.params).id) }));

  app.post('/api/maps/:id/scouts', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ templateId: z.string(), focusNodeId: uuid.nullable().optional(), mission: z.string().max(2000).optional(), name: z.string().max(80).optional(), schedule: z.string().max(100).nullable().optional() }), req.body);
    const row = await createScout(db, engine, id, input);
    return { id: row.id, name: row.name };
  });

  app.patch('/api/scouts/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ mission: z.string().max(2000).optional(), focusNodeId: uuid.nullable().optional(), name: z.string().min(1).max(80).optional() }), req.body);
    const current = await one<WorkflowRow>(db, "SELECT * FROM workflows WHERE id=$1 AND role='scout'", [id]);
    if (!current) throw notFound('斥候');
    if (input.focusNodeId && !(await one(db, 'SELECT 1 FROM map_nodes WHERE id=$1 AND map_id=$2', [input.focusNodeId, current.map_id]))) throw notFound('关注的节点');
    const templateId = current.scout.templateId ?? current.template_id?.replace(/^scout:/, '');
    const template = scoutTemplates.find((item) => item.id === templateId);
    if (input.focusNodeId === null && template?.needsFocus) throw new HttpError(400, 'FOCUS_REQUIRED', `「${template.name}」需要保留一个要深挖的节点`);
    const scout = { ...(input.mission !== undefined ? { mission: input.mission } : {}), ...(input.focusNodeId !== undefined ? { focusNodeId: input.focusNodeId } : {}) };
    await db.query('UPDATE workflows SET scout=scout || $2::jsonb, name=coalesce($3,name), updated_at=now() WHERE id=$1', [id, JSON.stringify(scout), input.name ?? null]);
    return { ok: true };
  });
};
