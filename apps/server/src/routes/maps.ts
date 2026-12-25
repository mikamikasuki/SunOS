import { randomUUID } from 'node:crypto';
import { mapFreshness } from '../maps/freshness.js';
import { personalProfileAbout } from '../personal-profile.js';
import { usableRealityReport } from '../research/reality.js';
import { z } from 'zod';
import { startMapFirstPrinciples } from '../maps/first-principles.js';
import { cancelMapJobs, flushGenerationFailures, generationFailure, launchMapJob, mapJobsSettled, mapWorkerRunning, releaseMapJobs, setGeneration, withMapGenerationStart } from '../maps/generation.js';
import { one, rows, tx, type Db, type Queryable } from '../db.js';
import { addDays, dateString, HttpError, idParam, modelRef, notFound, parse, today, uuid, type Route } from '../http.js';
import { getThinking, type AiService } from '../ai/index.js';
import { deepenMore, lessonLayer, personalizeAtlas, resumeAtlas, runReality, startAtlas } from '../maps/atlas.js';
import { buildLife, lifeEssentials, lifeMilestones, lifeOverview, startLife } from '../maps/life.js';
import { packById, packs as explorePacks, commonSections, sectionBlurb, SECTIONS_SETTING, type SectionSettings } from '../domains/explore/packs.js';
import { filterChildren } from '../maps/dedupe.js';
import { coachMap, expandNodeDraft, explainNode, generateMapDraft, odysseyPaths, quizNode } from '../maps/ai.js';
import { runMapTwoPaths } from '../maps/two-paths.js';
import { runMapLaborMindset } from '../maps/labor-mindset.js';
import { loadCommonFactors, runCommonFactors } from '../maps/common-factors.js';
import {
  ancestry, checkPrerequisite, fromMarkdown, getMap, getNode, insertDraft, mapStats, reviewSchedule, rootKind, toLink, toMap, toMarkdown, toNode,
  type MapKind, type MapRow, type NodeRow,
  type DraftNode,
} from '../maps/service.js';

const kind = z.enum(['life', 'knowledge', 'mind']);
const status = z.enum(['todo', 'doing', 'done', 'skipped']);
const nodeParams = z.object({ id: uuid, nodeId: uuid });

const mapPatch = z.object({
  title: z.string().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
  icon: z.string().max(8).optional(),
  color: z.string().max(20).optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
  archived: z.boolean().optional(),
});

const nodePatch = z.object({
  title: z.string().min(1).max(200).optional(),
  summary: z.string().max(4000).optional(),
  notes: z.string().max(100_000).optional(),
  kind: z.string().max(20).optional(),
  status: status.optional(),
  priority: z.number().int().min(0).max(3).optional(),
  dueDate: dateString.nullable().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  collapsed: z.boolean().optional(),
  parentId: uuid.optional(),
  position: z.number().int().min(0).max(1_000_000).optional(),
});

/** Persist creation receipts on the same transaction before launching background generation. */
export async function generateMap(db: Db, ai: AiService, payload: unknown, onCreated?: (client: Queryable, map: MapRow) => Promise<void>) {
  const input = parse(z.object({
    kind, prompt: z.string().min(2).max(4000),
    details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
    wheel: z.record(z.string(), z.number()).optional(),
    model: modelRef.nullable().optional(),
    intent: z.enum(['auto', 'learn', 'decide', 'plan', 'solve']).optional(),
    web: z.boolean().optional(),
    depth: z.enum(['standard', 'deep', 'deepest']).optional(),
    domain: z.string().max(40).optional(),
    reality: z.boolean().optional(),
  }), payload);
  if (input.kind === 'knowledge') {
    const id = await startAtlas(db, ai, { prompt: input.prompt, details: input.details, profile: await personalProfileAbout(db), model: input.model, intent: input.intent, web: input.web, depth: input.depth, domain: input.domain && input.domain !== 'auto' ? input.domain : undefined, reality: input.reality }, onCreated);
    return getMap(db, id);
  }
  if (input.kind === 'life') {
    const id = await startLife(db, ai, { prompt: input.prompt, details: input.details, wheel: input.wheel, profile: await personalProfileAbout(db), model: input.model, reality: input.reality ?? true }, onCreated);
    return getMap(db, id);
  }
  // The map exists (and is listed) from the start, marked as generating, so leaving the page while the model works
  // never loses it; the request still answers only after the draft is in, as before.
  const attempt = randomUUID();
  const meta: Record<string, unknown> = { prompt: input.prompt, details: input.details ?? {}, ...(input.wheel ? { wheel: input.wheel } : {}), generation: { attempt, status: 'running', stage: 'draft', errors: [] } };
  const placeholder = input.prompt.slice(0, 60);
  const map = await tx(db, async (c) => {
    const m = await one<MapRow>(c, 'INSERT INTO maps(kind,title,description,meta) VALUES ($1,$2,$3,$4) RETURNING *', [input.kind, placeholder, '', JSON.stringify(meta)]);
    await c.query('INSERT INTO map_nodes(map_id,kind,title,summary) VALUES ($1,$2,$3,$4)', [m!.id, rootKind[input.kind], placeholder, input.prompt]);
    await onCreated?.(c, m!);
    return m!;
  });
  let failure: unknown = null;
  launchMapJob(db, map.id, async () => {
    try {
      const { draft } = await generateMapDraft(ai, input.kind, { prompt: input.prompt, details: input.details, wheel: input.wheel, profile: await personalProfileAbout(db) }, input.model);
      if (!draft?.nodes?.length) throw new HttpError(502, 'MODEL_EMPTY', '模型没有生成任何节点，请换个描述或模型再试');
      await tx(db, async (c) => {
        const current = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1 FOR UPDATE', [map.id]);
        const root = await one<{ id: string; title: string; summary: string }>(c, 'SELECT id,title,summary FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL FOR UPDATE', [map.id]);
        if (!current || !root) throw notFound('地图或根节点');
        // Keep a title or description the user changed while the model was working.
        const title = current.title !== placeholder ? current.title : root.title !== placeholder ? root.title : (draft.title || input.prompt).slice(0, 120);
        const description = current.description ? current.description : draft.description ?? '';
        await c.query('UPDATE maps SET title=$2, description=$3 WHERE id=$1', [map.id, title, description]);
        await c.query('UPDATE map_nodes SET title=$2, summary=$3 WHERE id=$1', [root.id, title, root.summary !== input.prompt ? root.summary : draft.description ?? input.prompt]);
        await insertDraft(db, map.id, input.kind, root.id, draft.nodes, draft.links ?? [], c);
        // Large maps open progressively: first branch expanded, the rest collapsed.
        await c.query(`UPDATE map_nodes p SET collapsed = true WHERE p.map_id=$1 AND p.parent_id=$2 AND p.position > 0
          AND (SELECT count(*) FROM map_nodes WHERE map_id=$1) > 30 AND EXISTS (SELECT 1 FROM map_nodes c WHERE c.parent_id=p.id)`, [map.id, root.id]);
      });
      await setGeneration(db, map.id, { status: 'done', stage: 'done', error: null, finishedAt: new Date().toISOString() });
    } catch (error) { failure = error; throw error; }
  }, undefined, attempt);
  await mapJobsSettled(db, map.id);
  if (failure) throw failure;
  return getMap(db, map.id);
}

/** Atomically register a research start and an optional caller receipt before launching it. */
export async function startMapReality(db: Db, ai: AiService, id: string, payload: unknown, onStarted?: (client: Queryable, map: MapRow) => Promise<void>) {
  return withMapGenerationStart(db, id, async () => {
    const input = parse(z.object({ model: modelRef.nullable().optional() }), payload ?? {});
    let attempt: string | null = null;
    const map = await tx(db, async (c) => {
      if (onStarted) {
        const preview = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1', [id]);
        if (!preview) throw notFound('地图');
        // Chat actions lock their message before any shared map, matching other proposal writes.
        // Validation below can still roll back this receipt together with the start registration.
        await onStarted(c, preview);
      }
      const map = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1 FOR UPDATE', [id]);
      if (!map) throw notFound('地图');
      if (map.kind !== 'life' && map.kind !== 'knowledge') throw new HttpError(400, 'UNSUPPORTED', '只有人生规划和探索地图可以做真实反馈调研');
      if (map.meta.generation?.status === 'running') throw new HttpError(409, 'GENERATION_RUNNING', '这张地图还在生成，完成后再调研');
      attempt = await setGeneration(c, id, { status: 'running', stage: 'reality', errors: [], error: null });
      return map;
    });
    const details = Object.entries(map.meta.details ?? {}).map(([k, v]) => `- ${k}：${v}`).join('\n');
    launchMapJob(db, id, async () => {
      const report = await runReality(db, ai, id, map.meta.prompt ?? map.title, details, input.model);
      if (!report) throw new HttpError(502, 'REALITY_FAILED', '真实反馈调研未完成，已保留已有地图，请重试');
      if (report.missingOptions?.length) {
        throw new HttpError(502, 'MARKET_COMPARISON_INCOMPLETE', `请求的市场比较尚未完整，缺少方向：${report.missingOptions.join('、')}；部分报告已保留，请重试`);
      }
      if (map.kind === 'life') {
        await setGeneration(db, id, { stage: 'overview' });
        const essentials = lifeEssentials(db, ai, id, input.model).catch(() => undefined);
        await lifeOverview(db, ai, id, input.model);
        await essentials;
      }
      await setGeneration(db, id, { status: 'done', stage: 'done', error: null, finishedAt: new Date().toISOString() });
    }, undefined, attempt);
    return { started: true };
  });
}

export const mapRoutes: Route = (app, { db, ai, engine }) => {
  app.get('/api/maps', async (req) => {
    await flushGenerationFailures(db);
    const { archived } = req.query as { archived?: string };
    const maps = await rows<MapRow>(db, 'SELECT * FROM maps WHERE archived=$1 ORDER BY updated_at DESC', [archived === 'true']);
    const stats = await mapStats(db, maps.map((m) => m.id));
    return { items: maps.map((m) => {
      const failed = generationFailure(db, m.id, m.meta.generation);
      if (failed) m.meta = { ...m.meta, generation: { ...m.meta.generation, ...failed } };
      if (m.meta.generation?.status === 'running') m.meta = { ...m.meta, generation: { ...m.meta.generation, workerActive: mapWorkerRunning(db, m.id) } };
      return { ...toMap(m), stats: stats.get(m.id) };
    }) };
  });

  app.post('/api/maps', async (req) => {
    const input = parse(z.object({ kind, title: z.string().min(1).max(120), description: z.string().max(2000).default(''), icon: z.string().max(8).default(''), color: z.string().max(20).default('blue') }), req.body);
    const map = await tx(db, async (c) => {
      const m = await one<MapRow>(c, 'INSERT INTO maps(kind,title,description,icon,color) VALUES ($1,$2,$3,$4,$5) RETURNING *', [input.kind, input.title, input.description, input.icon, input.color]);
      await c.query('INSERT INTO map_nodes(map_id,kind,title,summary) VALUES ($1,$2,$3,$4)', [m!.id, rootKind[input.kind], input.title, input.description]);
      return m!;
    });
    return getMap(db, map.id);
  });

  app.post('/api/maps/generate', async (req) => generateMap(db, ai, req.body));

  app.post('/api/maps/:id/personalize', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ answers: z.record(z.string(), z.string().max(1000)), model: modelRef.nullable().optional() }), req.body);
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
    if (!map) throw notFound('地图');
    await personalizeAtlas(db, ai, map, input.answers, input.model);
    return getMap(db, id);
  });

  app.post('/api/maps/:id/resume', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    if (!(await resumeAtlas(db, ai, id, input.model))) throw notFound('地图');
    return getMap(db, id);
  });

  app.post('/api/maps/import', async (req) => {
    const input = parse(z.object({ kind: kind.default('mind'), markdown: z.string().min(1).max(500_000) }), req.body);
    const parsed = fromMarkdown(input.markdown);
    if (!parsed.nodes.length) throw new HttpError(400, 'IMPORT_EMPTY', '没有识别到列表或标题结构');
    const map = await tx(db, async (c) => {
      const m = await one<MapRow>(c, 'INSERT INTO maps(kind,title,description) VALUES ($1,$2,$3) RETURNING *', [input.kind, parsed.title.slice(0, 120), parsed.description]);
      const root = await one<{ id: string }>(c, 'INSERT INTO map_nodes(map_id,kind,title) VALUES ($1,$2,$3) RETURNING id', [m!.id, rootKind[input.kind], parsed.title.slice(0, 200)]);
      await insertDraft(db, m!.id, input.kind, root!.id, parsed.nodes, [], c, true);
      return { id: m!.id, rootId: root!.id };
    });
    return getMap(db, map.id);
  });

  app.get('/api/maps/:id', async (req) => {
    const data = await getMap(db, parse(idParam, req.params).id);
    // How old the map's conclusions are, and whether they should be re-checked (maps/freshness.ts).
    return { ...data, freshness: mapFreshness(data.map as any) };
  });

  app.get('/api/maps/:id/export', async (req, reply) => {
    const data = await getMap(db, parse(idParam, req.params).id);
    reply.header('content-type', 'text/markdown; charset=utf-8');
    return toMarkdown(data.map, data.nodes);
  });

  app.patch('/api/maps/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(mapPatch, req.body);
    await tx(db, async (c) => {
      const current = await one<MapRow>(c, 'SELECT * FROM maps WHERE id=$1 FOR UPDATE', [id]);
      if (!current) throw notFound('地图');
      await c.query('UPDATE maps SET title=$2, description=$3, icon=$4, color=$5, meta=$6, archived=$7, updated_at=now() WHERE id=$1', [
        id, input.title ?? current.title, input.description ?? current.description, input.icon ?? current.icon, input.color ?? current.color,
        JSON.stringify(input.meta ? { ...current.meta, ...input.meta } : current.meta), input.archived ?? current.archived]);
      if (input.title) await c.query('UPDATE map_nodes SET title=$2 WHERE map_id=$1 AND parent_id IS NULL', [id, input.title]);
    });
    return getMap(db, id);
  });

  app.delete('/api/maps/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    await cancelMapJobs(db, id);
    try { await engine.removeMap(id); }
    finally { releaseMapJobs(db, id); }
    return { ok: true };
  });

  app.post('/api/maps/:id/nodes', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ parentId: uuid, title: z.string().min(1).max(200), kind: z.string().max(20).optional(), position: z.number().int().min(0).max(1_000_000).optional(), dueDate: dateString.nullable().optional() }), req.body);
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
    if (!map) throw notFound('地图');
    const parent = await getNode(db, id, input.parentId);
    const defaultKind: Record<string, string> = { vision: 'area', area: 'goal', goal: 'milestone', milestone: 'action', action: 'action', habit: 'habit', topic: 'module', module: 'concept', concept: 'concept', project: 'concept', idea: 'idea' };
    const node = await tx(db, async (c) => {
      let position = input.position;
      if (position === undefined) position = ((await one<{ max: number | null }>(c, 'SELECT max(position) AS max FROM map_nodes WHERE parent_id=$1', [parent.id]))?.max ?? -1) + 1;
      else await c.query('UPDATE map_nodes SET position=position+1 WHERE parent_id=$1 AND position>=$2', [parent.id, position]);
      const n = await one<NodeRow>(c, 'INSERT INTO map_nodes(map_id,parent_id,position,kind,title,due_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [id, parent.id, position, input.kind ?? defaultKind[parent.kind] ?? 'idea', input.title, input.dueDate ?? null]);
      await c.query('UPDATE maps SET updated_at=now() WHERE id=$1', [id]);
      return n!;
    });
    return toNode(node);
  });

  app.patch('/api/maps/:id/nodes/:nodeId', async (req) => {
    const { id, nodeId } = parse(nodeParams, req.params);
    const input = parse(nodePatch, req.body);
    await tx(db, async (c) => {
      // Root edits take the map lock first, matching the map PATCH lock order so
      // title synchronization stays atomic. Other nodes need only their own row.
      const preview = await getNode(c, id, nodeId);
      const syncRootTitle = !preview.parent_id && input.title !== undefined;
      if (!preview.parent_id && !await one(c, 'SELECT id FROM maps WHERE id=$1 FOR UPDATE', [id])) throw notFound('地图');
      const node = await one<NodeRow>(c, 'SELECT * FROM map_nodes WHERE id=$1 AND map_id=$2 FOR UPDATE', [nodeId, id]);
      if (!node) throw notFound('地图节点');
      if (input.parentId && input.parentId !== node.parent_id || input.position !== undefined) {
        if (!node.parent_id) throw new HttpError(400, 'ROOT_IMMOVABLE', '根节点不能移动');
        const target = input.parentId ?? node.parent_id;
        if (!await one(c, 'SELECT id FROM map_nodes WHERE id=$1 AND map_id=$2', [target, id])) throw notFound('地图父节点');
        const cycle = await one(c, `WITH RECURSIVE up AS (SELECT id, parent_id FROM map_nodes WHERE id=$1 UNION SELECT n.id, n.parent_id FROM map_nodes n JOIN up ON n.id=up.parent_id) SELECT 1 FROM up WHERE id=$2`, [target, nodeId]);
        if (cycle) throw new HttpError(400, 'MOVE_CYCLE', '不能把节点移动到它自己的子节点下');
        await c.query('UPDATE map_nodes SET position=position-1 WHERE parent_id=$1 AND position>$2', [node.parent_id, node.position]);
        const max = (await one<{ max: number | null }>(c, 'SELECT max(position) AS max FROM map_nodes WHERE parent_id=$1 AND id<>$2', [target, nodeId]))?.max ?? -1;
        const position = Math.min(input.position ?? max + 1, max + 1);
        await c.query('UPDATE map_nodes SET position=position+1 WHERE parent_id=$1 AND position>=$2 AND id<>$3', [target, position, nodeId]);
        await c.query('UPDATE map_nodes SET parent_id=$2, position=$3, updated_at=now() WHERE id=$1', [nodeId, target, position]);
      }
      // Update only fields present in the request. A full-row write based on a
      // snapshot can erase unrelated edits made by another writer.
      const columns: Record<string, string> = {
        title: 'title', summary: 'summary', notes: 'notes', kind: 'kind', status: 'status',
        priority: 'priority', dueDate: 'due_date', data: 'data', collapsed: 'collapsed',
      };
      const assignments: string[] = [];
      const values: unknown[] = [nodeId];
      for (const [field, column] of Object.entries(columns)) {
        const value = input[field as keyof typeof input];
        if (value === undefined) continue;
        values.push(field === 'data' ? JSON.stringify(value) : value);
        assignments.push(`${column}=$${values.length}`);
      }
      if (assignments.length) {
        assignments.push('updated_at=now()');
        await c.query(`UPDATE map_nodes SET ${assignments.join(', ')} WHERE id=$1`, values);
      }
      if (input.status && input.status !== node.status) {
        await c.query("UPDATE tasks SET status=$2, completed_at=CASE WHEN $2='done' THEN now() ELSE NULL END, updated_at=now() WHERE node_id=$1", [nodeId, input.status === 'done' ? 'done' : 'todo']);
      }
      // Root title and map title are one logical value; update both atomically.
      if (syncRootTitle) await c.query('UPDATE maps SET title=$2, updated_at=now() WHERE id=$1', [id, input.title]);
      else await c.query('UPDATE maps SET updated_at=now() WHERE id=$1', [id]);
    });
    return toNode(await getNode(db, id, nodeId));
  });

  app.delete('/api/maps/:id/nodes/:nodeId', async (req) => {
    const { id, nodeId } = parse(nodeParams, req.params);
    const node = await getNode(db, id, nodeId);
    if (!node.parent_id) throw new HttpError(400, 'ROOT_UNDELETABLE', '根节点不能删除，可以直接删除整张地图');
    await tx(db, async (c) => {
      await c.query('DELETE FROM map_nodes WHERE id=$1', [nodeId]);
      await c.query('UPDATE map_nodes SET position=position-1 WHERE parent_id=$1 AND position>$2', [node.parent_id, node.position]);
    });
    return { ok: true };
  });

  app.post('/api/maps/:id/links', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ sourceId: uuid, targetId: uuid, kind: z.enum(['prerequisite', 'related', 'supports']).default('related'), label: z.string().max(60).default('') }), req.body);
    if (input.sourceId === input.targetId) throw new HttpError(400, 'LINK_SELF', '不能连接到自身');
    const link = await tx(db, async (c) => {
      if (!await one(c, 'SELECT id FROM maps WHERE id=$1 FOR UPDATE', [id])) throw notFound('地图');
      for (const nodeId of [input.sourceId, input.targetId]) if (!await one(c, 'SELECT id FROM map_nodes WHERE id=$1 AND map_id=$2', [nodeId, id])) throw notFound('节点');
      if (input.kind === 'prerequisite') await checkPrerequisite(c, id, input.sourceId, input.targetId);
      return one(c, 'INSERT INTO map_links(map_id,source_id,target_id,kind,label) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (source_id,target_id,kind) DO UPDATE SET label=EXCLUDED.label RETURNING *', [id, input.sourceId, input.targetId, input.kind, input.label]);
    });
    return toLink(link as never);
  });

  app.delete('/api/maps/:id/links/:linkId', async (req) => {
    const { id, linkId } = parse(z.object({ id: uuid, linkId: uuid }), req.params);
    await db.query('DELETE FROM map_links WHERE id=$1 AND map_id=$2', [linkId, id]);
    return { ok: true };
  });

  // ---------- AI actions ----------
  const mapAndNode = async (params: unknown) => {
    const { id, nodeId } = parse(nodeParams, params);
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
    if (!map) throw notFound('地图');
    const node = await getNode(db, id, nodeId);
    return { map, node, path: await ancestry(db, node) };
  };

  app.post('/api/maps/:id/nodes/:nodeId/expand', async (req) => {
    const { map, node, path } = await mapAndNode(req.params);
    const invest = map.meta.invest;
    if (map.kind === 'invest' && invest?.mode === 'portfolio' && !await one(db, 'SELECT id FROM invest_portfolios WHERE id=$1', [invest.portfolioId])) {
      throw new HttpError(410, 'PORTFOLIO_DELETED', '关联投资组合已删除，历史分析仍保留；请为现有组合新建分析地图');
    }
    const input = parse(z.object({ instruction: z.string().max(2000).default(''), model: modelRef.nullable().optional() }), req.body ?? {});
    const siblings = node.parent_id ? (await rows<{ title: string }>(db, 'SELECT title FROM map_nodes WHERE parent_id=$1 AND id<>$2', [node.parent_id, node.id])).map((r) => r.title) : [];
    const children = (await rows<{ title: string }>(db, 'SELECT title FROM map_nodes WHERE parent_id=$1', [node.id])).map((r) => r.title);
    // Domain packs say what "deeper" means in their field.
    const focus = map.kind === 'knowledge' ? packById(map.meta.domain).deepenFocus : '';
    const { draft } = await expandNodeDraft(ai, map.kind as MapKind, path, siblings, children, [input.instruction, focus].filter(Boolean).join('\n'), input.model);
    if (!draft?.nodes?.length) throw new HttpError(502, 'MODEL_EMPTY', '模型没有生成子节点');
    // Drop direct children that repeat any title already in the map (and their own subtrees).
    const all = (await rows<{ title: string }>(db, 'SELECT title FROM map_nodes WHERE map_id=$1', [map.id])).map((r) => r.title);
    const top = draft.nodes.filter((n) => n.parent === 'root');
    const { dropped } = filterChildren(top, all, path.map((p) => p.title));
    const droppedRefs = new Set(dropped.map((d) => d.ref));
    const keepNode = (n: DraftNode): boolean => !droppedRefs.has(n.ref) && (n.parent === 'root' || keepNode(draft.nodes.find((x) => x.ref === n.parent) ?? { ref: '', parent: 'root', kind: '', title: '' }));
    const nodes = draft.nodes.filter(keepNode);
    if (!nodes.length) throw new HttpError(409, 'NO_NEW_CONTENT', '这个节点再展开只会重复地图里已有的内容，可以换个方向，或在说明里写清楚想深入哪一点');
    const created = await insertDraft(db, map.id, map.kind as MapKind, node.id, nodes, draft.links ?? []);
    if (node.collapsed) await db.query('UPDATE map_nodes SET collapsed=false WHERE id=$1', [node.id]);
    return { created, duplicatesDropped: dropped.length, ...(await getMap(db, map.id)) };
  });

  const sectionSettings = async () => (await one<{ value: SectionSettings }>(db, 'SELECT value FROM settings WHERE key=$1', [SECTIONS_SETTING]))?.value ?? { disabled: {} };
  app.get('/api/maps/packs', async () => {
    const { disabled } = await sectionSettings();
    const spec = (packId: string, common: boolean) => (s: (typeof commonSections)[number]) => ({ id: s.id, label: s.label, description: sectionBlurb(s.description), common, enabled: !(disabled[packId] ?? []).includes(s.id) });
    return {
      items: explorePacks.map((p) => ({ id: p.id, label: p.label, description: p.description, sections: p.sections.map((s) => s.label), sectionSpecs: [...commonSections.map(spec(p.id, true)), ...p.sections.map(spec(p.id, false))], tools: p.tools, workflows: p.workflows, webByDefault: p.webByDefault })),
      common: commonSections.map((s) => s.label),
    };
  });

  // Fresh 真实反馈 research for an existing map. Life maps also rewrite their 全景 page with it.
  app.post('/api/maps/:id/reality', async (req) => startMapReality(db, ai, parse(idParam, req.params).id, req.body));

  // The 「第一性原理」 section: a background run of the shared first-principles agent with what the map knows.
  app.post('/api/maps/:id/first-principles', async (req) => startMapFirstPrinciples(db, ai, parse(idParam, req.params).id, req.body));

  // 「你的地图之间的共同点」: a constraint, assumption, resource or risk shared by several maps (maps/common-factors.ts).
  app.get('/api/maps-common', async () => ({ result: await loadCommonFactors(db) }));
  app.post('/api/maps-common', async (req) => runCommonFactors(db, ai, parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {}).model));

  // 「两条路」: the conventional path against the 孙学 path for this map's decision; kept in meta.twoPaths.
  app.post('/api/maps/:id/two-paths', async (req) => runMapTwoPaths(db, ai, parse(idParam, req.params).id, req.body));
  app.post('/api/maps/:id/labor-mindset', async (req) => runMapLaborMindset(db, ai, parse(idParam, req.params).id, req.body));
  // 须知 and 里程碑对照 of a life map, run on demand (maps made before them, or a retry after a failure).
  const lifeMap = async (params: unknown) => {
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [parse(idParam, params).id]);
    if (!map) throw notFound('地图');
    if (map.kind !== 'life') throw new HttpError(400, 'UNSUPPORTED', '只有人生规划地图有这一项');
    return map;
  };
  const lifeModel = (body: unknown) => parse(z.object({ model: modelRef.nullable().optional() }), body ?? {}).model;
  app.post('/api/maps/:id/life/essentials', async (req) => { const map = await lifeMap(req.params); return { essentials: await lifeEssentials(db, ai, map.id, lifeModel(req.body)) }; });
  app.post('/api/maps/:id/life/milestones', async (req) => { const map = await lifeMap(req.params); return { milestones: await lifeMilestones(db, ai, map.id, lifeModel(req.body)) }; });

  // Rebuild a life map whose background build failed or was interrupted.
  app.post('/api/maps/:id/life/resume', async (req) => {
    const { id } = parse(idParam, req.params);
    return withMapGenerationStart(db, id, async () => {
      const map = await one<MapRow>(db, "SELECT * FROM maps WHERE id=$1 AND kind='life'", [id]);
      if (!map) throw notFound('地图');
      const profile = await personalProfileAbout(db);
      const attempt = await setGeneration(db, id, { status: 'running', stage: 'draft', errors: [], error: null });
      launchMapJob(db, id, () => buildLife(db, ai, id, { prompt: map.meta.prompt ?? map.title, details: map.meta.details, wheel: map.meta.wheel, profile, reality: Boolean(map.meta.realityRequested && !usableRealityReport(map.meta.reality)) }), undefined, attempt);
      return getMap(db, id);
    });
  });

  // One more round of level-by-level deepening, for the whole map or one branch.
  app.post('/api/maps/:id/deepen', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ nodeId: uuid.nullable().optional(), calls: z.number().int().min(1).max(20).optional(), model: modelRef.nullable().optional() }), req.body ?? {});
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
    if (!map) throw notFound('地图');
    const invest = map.meta.invest;
    if (map.kind === 'invest' && invest?.mode === 'portfolio' && !await one(db, 'SELECT id FROM invest_portfolios WHERE id=$1', [invest.portfolioId])) {
      throw new HttpError(410, 'PORTFOLIO_DELETED', '关联投资组合已删除，历史分析仍保留；请为现有组合新建分析地图');
    }
    const r = await deepenMore(db, ai, id, input);
    if (r === null) throw notFound('地图');
    if (r === 'running') throw new HttpError(409, 'GENERATION_RUNNING', '这张地图还在生成，完成后再深入');
    return r;
  });

  // Which information sections a domain generates. At least one must stay on.
  app.put('/api/maps/packs/:id/sections', async (req) => {
    const pack = explorePacks.find((p) => p.id === (req.params as { id: string }).id);
    if (!pack) throw notFound('领域');
    const { disabled } = parse(z.object({ disabled: z.array(z.string()).max(40) }), req.body);
    const ids = [...commonSections, ...pack.sections].map((s) => s.id);
    const unknown = disabled.filter((d) => !ids.includes(d));
    if (unknown.length) throw new HttpError(400, 'UNKNOWN_SECTION', `「${pack.label}」没有这些板块：${unknown.join('、')}`);
    if (ids.every((id) => disabled.includes(id))) throw new HttpError(400, 'NO_SECTIONS', '至少保留一个板块');
    const current = await sectionSettings();
    const value = { disabled: { ...current.disabled, [pack.id]: [...new Set(disabled)] } };
    await db.query('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value', [SECTIONS_SETTING, JSON.stringify(value)]);
    return { id: pack.id, disabled: value.disabled[pack.id] };
  });

  app.post('/api/maps/:id/nodes/:nodeId/explain', async (req) => {
    const { map, path } = await mapAndNode(req.params);
    const input = parse(z.object({ question: z.string().max(2000).default(''), model: modelRef.nullable().optional() }), req.body ?? {});
    return explainNode(ai, map.kind as MapKind, path, input.question, input.model);
  });

  app.post('/api/maps/:id/nodes/:nodeId/lesson', async (req) => {
    const { map, node, path } = await mapAndNode(req.params);
    const input = parse(z.object({ model: modelRef.nullable().optional(), reset: z.boolean().default(false) }), req.body ?? {});
    const oldLessons = node.data.lessons === undefined ? [] : node.data.lessons;
    const validLessons = z.array(z.object({ oneLiner: z.string(), explanation: z.string() }).passthrough()).safeParse(oldLessons);
    if (!input.reset && !validLessons.success) throw new HttpError(400, 'LESSONS_INVALID', '已有讲解格式不完整，原内容仍保留；请使用重新生成讲解');
    const previous = input.reset ? [] : validLessons.success ? validLessons.data : [];
    if (previous.length >= 3) throw new HttpError(400, 'LESSON_MAX', '已经讲到最深的一层了，可以用「展开子节点」继续细分');
    const { lesson } = await lessonLayer(ai, map, path, previous, input.model, (await getThinking(db)).mode === 'sunxue');
    const lessons = [...previous, lesson];
    await db.query("UPDATE map_nodes SET data = data || jsonb_build_object('lessons', $2::jsonb), status = CASE WHEN status='todo' THEN 'doing' ELSE status END, updated_at=now() WHERE id=$1", [node.id, JSON.stringify(lessons)]);
    return toNode(await getNode(db, map.id, node.id));
  });

  app.post('/api/maps/:id/nodes/:nodeId/quiz', async (req) => {
    const { path } = await mapAndNode(req.params);
    const input = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    return quizNode(ai, path, input.model);
  });

  app.post('/api/maps/:id/nodes/:nodeId/review', async (req) => {
    const { map, node } = await mapAndNode(req.params);
    const { grade } = parse(z.object({ grade: z.number().int().min(0).max(5) }), req.body);
    await tx(db, async (c) => {
      const latest = await one<NodeRow>(c, 'SELECT * FROM map_nodes WHERE id=$1 AND map_id=$2 FOR UPDATE', [node.id, map.id]);
      if (!latest) throw notFound('知识点');
      const review = reviewSchedule(latest.data.review, grade);
      const nextStatus = latest.status === 'todo' ? 'doing' : review.reps >= 3 && grade >= 4 ? 'done' : latest.status;
      await c.query('UPDATE map_nodes SET data=$2, status=$3, updated_at=now() WHERE id=$1', [latest.id, JSON.stringify({ ...latest.data, review }), nextStatus]);
    });
    return toNode(await getNode(db, map.id, node.id));
  });

  app.post('/api/maps/:id/nodes/:nodeId/task', async (req) => {
    const { map, node } = await mapAndNode(req.params);
    return tx(db, async (c) => {
      await c.query('SELECT id FROM maps WHERE id=$1 FOR UPDATE', [map.id]);
      const latest = await getNode(c, map.id, node.id);
      const existing = await one(c, 'SELECT id FROM tasks WHERE node_id=$1', [node.id]);
      if (existing) return existing;
      const task = await one(c, "INSERT INTO tasks(title,notes,due_date,priority,map_id,node_id,source,status,completed_at) VALUES ($1,$2,$3,$4,$5,$6,'map',$7,CASE WHEN $7='done' THEN now() ELSE NULL END) RETURNING id",
        [latest.title, latest.summary, latest.due_date, latest.priority, map.id, latest.id, latest.status === 'done' ? 'done' : 'todo']);
      if (latest.status === 'todo') await c.query("UPDATE map_nodes SET status='doing' WHERE id=$1", [node.id]);
      return task;
    });
  });

  app.post('/api/maps/:id/coach', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
    if (!map) throw notFound('地图');
    const nodes = await rows<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1', [id]);
    const result = await coachMap(ai, map.kind as MapKind, map.title, nodes, input.model);
    const valid = new Set(nodes.map((n) => n.id));
    const coach = { ...result, nextActions: result.nextActions.map((a) => ({ ...a, nodeId: a.nodeId && valid.has(a.nodeId) ? a.nodeId : null })), at: new Date().toISOString() };
    delete (coach as { usage?: unknown }).usage;
    await db.query('UPDATE maps SET meta = meta || $2 WHERE id=$1', [id, JSON.stringify({ coach })]);
    return coach;
  });

  app.post('/api/maps/:id/actions', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ items: z.array(z.object({ title: z.string().min(1).max(200), reason: z.string().max(1000).default(''), nodeId: uuid.nullable().optional(), dueInDays: z.number().int().min(0).max(365).optional() })).min(1).max(10) }), req.body);
    const created = await tx(db, async (c) => {
      if (!await one(c, 'SELECT id FROM maps WHERE id=$1 FOR UPDATE', [id])) throw notFound('地图');
      const tasks: unknown[] = [];
      for (const item of input.items) {
        if (item.nodeId && !await one(c, 'SELECT id FROM map_nodes WHERE id=$1 AND map_id=$2', [item.nodeId, id])) throw new HttpError(400, 'ACTION_NODE_MAP', '行动节点不属于这张地图');
        tasks.push(await one(c, "INSERT INTO tasks(title,notes,due_date,map_id,node_id,source) VALUES ($1,$2,$3,$4,$5,'coach') RETURNING id, title",
          [item.title, item.reason, item.dueInDays !== undefined ? addDays(today(), item.dueInDays) : null, id, item.nodeId ?? null]));
      }
      return tasks;
    });
    return { items: created };
  });

  app.post('/api/maps/:id/paths', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(z.object({ context: z.string().max(4000).default(''), model: modelRef.nullable().optional() }), req.body ?? {});
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
    if (!map) throw notFound('地图');
    const wheel = map.meta.wheel ? `生活平衡轮：${JSON.stringify(map.meta.wheel)}` : '';
    const { paths } = await odysseyPaths(ai, `${map.title}。${map.description}`, `${input.context}\n${wheel}\n关于用户：${await personalProfileAbout(db)}`, input.model);
    await db.query('UPDATE maps SET meta = meta || $2, updated_at=now() WHERE id=$1', [id, JSON.stringify({ paths, pathsAt: new Date().toISOString() })]);
    return { paths };
  });

  app.post('/api/maps/:id/paths/:index/apply', async (req) => {
    const { id, index } = parse(z.object({ id: uuid, index: z.coerce.number().int().min(0).max(5) }), req.params);
    const input = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
    const path = map?.meta.paths?.[index];
    if (!map || !path) throw notFound('路径');
    const root = await one<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [id]);
    const instruction = `用户选择了这条五年路径，请把它落地为领域/目标/里程碑/行动：\n${path.title}：${path.summary}\n里程碑：${(path.milestones ?? []).map((m: { year: number; title: string }) => `第${m.year}年 ${m.title}`).join('；')}\n需要验证的问题（可转化为最早的行动）：${(path.questions ?? []).join('；')}`;
    const areas = (await rows<{ title: string }>(db, 'SELECT title FROM map_nodes WHERE parent_id=$1 ORDER BY position', [root!.id])).map((r) => r.title);
    // Show the existing goals and milestones so the model extends the plan instead of restating it.
    const outline = (await rows<{ title: string; depth: number }>(db, `WITH RECURSIVE t AS (
        SELECT id, title, position, 0 AS depth, ARRAY[position] AS path FROM map_nodes WHERE parent_id=$1
        UNION ALL SELECT n.id, n.title, n.position, t.depth + 1, t.path || n.position FROM map_nodes n JOIN t ON n.parent_id=t.id WHERE t.depth < 2
      ) SELECT title, depth FROM t ORDER BY path LIMIT 120`, [root!.id])).map((r) => `${'  '.repeat(r.depth)}- ${r.title}`).join('\n');
    const merge = areas.length ? `\n\n地图现有结构（领域/目标/里程碑）：\n${outline}\n\n属于已有领域的内容，请用与之完全相同的标题作为领域节点（系统会自动合并）。只补充这条路径带来的新目标、里程碑和行动；与现有目标或里程碑含义相同的不要重复生成。` : '';
    const { draft } = await expandNodeDraft(ai, 'life', [root!], [], areas, instruction + merge, input.model);
    await insertDraft(db, id, 'life', root!.id, draft.nodes ?? [], draft.links ?? []);
    await db.query('UPDATE maps SET meta = meta || $2 WHERE id=$1', [id, JSON.stringify({ chosenPath: index })]);
    return getMap(db, id);
  });
};
