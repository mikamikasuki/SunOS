import { one, rows, tx, type Db, type Queryable } from '../db.js';
import { addDays, HttpError, isCalendarDate, notFound, today } from '../http.js';
import { corePacks } from '../domains/index.js';
import { flushGenerationFailures, generationFailure, mapWorkerRunning } from './generation.js';

export type MapKind = 'life' | 'knowledge' | 'mind' | 'invest';
export type NodeStatus = 'todo' | 'doing' | 'done' | 'skipped';

export interface MapRow {
  id: string; kind: MapKind; title: string; description: string; icon: string; color: string;
  meta: Record<string, any>; archived: boolean; created_at: string; updated_at: string;
}
export interface NodeRow {
  id: string; map_id: string; parent_id: string | null; position: number; kind: string; title: string;
  summary: string; notes: string; status: NodeStatus; priority: number; due_date: string | null;
  data: Record<string, any>; collapsed: boolean; created_at: string; updated_at: string;
}
export interface LinkRow { id: string; map_id: string; source_id: string; target_id: string; kind: string; label: string }

export const rootKind = Object.fromEntries(corePacks.map((p) => [p.mapKind, p.rootKind])) as Record<MapKind, string>;
export const nodeKinds = Object.fromEntries(corePacks.map((p) => [p.mapKind, p.nodeKinds])) as Record<MapKind, string[]>;

const fallbackKind = Object.fromEntries(corePacks.map((p) => [p.mapKind, p.fallbackKind])) as Record<MapKind, string>;

export function toMap(m: MapRow) {
  return { id: m.id, kind: m.kind, title: m.title, description: m.description, icon: m.icon, color: m.color, meta: m.meta, archived: m.archived, createdAt: m.created_at, updatedAt: m.updated_at };
}
export function toNode(n: NodeRow) {
  return { id: n.id, mapId: n.map_id, parentId: n.parent_id, position: n.position, kind: n.kind, title: n.title, summary: n.summary, notes: n.notes, status: n.status, priority: n.priority, dueDate: n.due_date, data: n.data, collapsed: n.collapsed, createdAt: n.created_at, updatedAt: n.updated_at };
}
export function toLink(l: LinkRow) {
  return { id: l.id, sourceId: l.source_id, targetId: l.target_id, kind: l.kind, label: l.label };
}

export async function checkPrerequisite(client: Queryable, mapId: string, sourceId: string, targetId: string) {
  const cycle = await one(client, `WITH RECURSIVE reachable(id) AS (
    SELECT target_id FROM map_links WHERE map_id=$1 AND source_id=$2 AND kind='prerequisite'
    UNION SELECT l.target_id FROM map_links l JOIN reachable r ON l.source_id=r.id WHERE l.map_id=$1 AND l.kind='prerequisite'
  ) SELECT id FROM reachable WHERE id=$3 LIMIT 1`, [mapId, targetId, sourceId]);
  if (cycle || sourceId === targetId) throw new HttpError(400, 'PREREQUISITE_CYCLE', '先修关系形成了循环，请保留一个明确的学习顺序');
}

/** Leaf-weighted progress: a node is complete when all non-skipped leaves below it are done. */
export function progress(nodes: Pick<NodeRow, 'id' | 'parent_id' | 'status'>[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const remaining = new Map(nodes.map((node) => [node.id, 0]));
  const totals = new Map(nodes.map((node) => [node.id, { done: 0, total: 0 }]));
  for (const node of nodes) if (node.parent_id && byId.has(node.parent_id)) remaining.set(node.parent_id, remaining.get(node.parent_id)! + 1);
  const parents = new Set(nodes.flatMap((node) => node.parent_id ? [node.parent_id] : []));
  const queue = nodes.filter((node) => remaining.get(node.id) === 0).map((node) => node.id);
  const result = new Map<string, { done: number; total: number }>();
  for (let i = 0; i < queue.length; i++) {
    const node = byId.get(queue[i])!;
    let score = totals.get(node.id)!;
    if (node.status === 'skipped') score = { done: 0, total: 0 };
    else if (!parents.has(node.id)) score = { done: node.status === 'done' ? 1 : 0, total: 1 };
    result.set(node.id, score);
    if (node.parent_id && byId.has(node.parent_id)) {
      const parent = totals.get(node.parent_id)!;
      parent.done += score.done; parent.total += score.total;
      const pending = remaining.get(node.parent_id)! - 1;
      remaining.set(node.parent_id, pending);
      if (!pending) queue.push(node.parent_id);
    }
  }
  if (result.size !== nodes.length) throw new HttpError(400, 'MAP_HIERARCHY_INVALID', '地图存在循环父子关系，请修正节点的 parentId 后重试');
  return result;
}

export async function mapStats(db: Queryable, mapIds: string[]) {
  if (!mapIds.length) return new Map<string, { nodes: number; done: number; doing: number; percent: number; dueSoon: number }>();
  const all = await rows<Pick<NodeRow, 'id' | 'parent_id' | 'status' | 'map_id' | 'due_date'>>(db, 'SELECT id, parent_id, status, map_id, due_date FROM map_nodes WHERE map_id = ANY($1)', [mapIds]);
  const stats = new Map<string, { nodes: number; done: number; doing: number; percent: number; dueSoon: number }>();
  const soon = addDays(today(), 7);
  for (const id of mapIds) {
    const nodes = all.filter((n) => n.map_id === id);
    const p = progress(nodes);
    const root = nodes.find((n) => !n.parent_id);
    const score = root ? p.get(root.id) : undefined;
    stats.set(id, {
      nodes: nodes.length,
      done: nodes.filter((n) => n.status === 'done').length,
      doing: nodes.filter((n) => n.status === 'doing').length,
      percent: score && score.total ? Math.round((score.done / score.total) * 100) : 0,
      dueSoon: nodes.filter((n) => n.due_date && n.due_date <= soon && n.status !== 'done' && n.status !== 'skipped').length,
    });
  }
  return stats;
}

export async function getMap(db: Queryable, id: string) {
  await flushGenerationFailures(db, id);
  const map = await one<MapRow>(db, 'SELECT * FROM maps WHERE id=$1', [id]);
  if (!map) throw notFound('地图');
  const failed = generationFailure(db, id, map.meta.generation);
  if (failed) map.meta = { ...map.meta, generation: { ...map.meta.generation, ...failed } };
  if (map.meta.generation?.status === 'running') map.meta = { ...map.meta, generation: { ...map.meta.generation, workerActive: mapWorkerRunning(db, id) } };
  const nodes = await rows<NodeRow>(db, 'SELECT * FROM map_nodes WHERE map_id=$1 ORDER BY position, created_at', [id]);
  const links = await rows<LinkRow>(db, 'SELECT * FROM map_links WHERE map_id=$1', [id]);
  const p = progress(nodes);
  const tasks = await rows<{ node_id: string; id: string; status: string }>(db, 'SELECT node_id, id, status FROM tasks WHERE map_id=$1 AND node_id IS NOT NULL', [id]);
  const taskByNode = new Map(tasks.map((t) => [t.node_id, { id: t.id, status: t.status }]));
  return {
    map: toMap(map),
    nodes: nodes.map((n) => ({ ...toNode(n), progress: p.get(n.id) ?? { done: 0, total: 0 }, task: taskByNode.get(n.id) ?? null })),
    links: links.map(toLink),
  };
}

export async function getNode(db: Queryable, mapId: string, nodeId: string) {
  const node = await one<NodeRow>(db, 'SELECT * FROM map_nodes WHERE id=$1 AND map_id=$2', [nodeId, mapId]);
  if (!node) throw notFound('节点');
  return node;
}

/** Path from root to the node, used to give AI prompts their context. */
export async function ancestry(db: Queryable, node: NodeRow): Promise<NodeRow[]> {
  const path = await rows<NodeRow>(db, `
    WITH RECURSIVE up AS (
      SELECT *, 0 AS depth, ARRAY[id] AS visited FROM map_nodes WHERE id=$1 AND map_id=$2
      UNION ALL SELECT n.*, up.depth + 1, up.visited || n.id FROM map_nodes n JOIN up ON n.id=up.parent_id
      WHERE n.map_id=$2 AND NOT n.id=ANY(up.visited)
    ) SELECT * FROM up ORDER BY depth DESC`, [node.id, node.map_id]);
  if (path.length && path[0].parent_id) throw new HttpError(400, 'MAP_HIERARCHY_INVALID', '地图父子关系损坏，请修正跨地图或循环父节点后重试');
  return path;
}

export interface DraftNode {
  ref: string; parent: string; kind: string; title: string; summary?: string; notes?: string; status?: NodeStatus; dueDate?: string;
  dueInDays?: number | null; estimate?: string; resources?: { title: string; url?: string; type?: string }[];
  keyResults?: { title: string; target?: number; unit?: string }[];
  /** 入门 / 进阶 / 高级 — how deep into the field this concept sits. */
  level?: string;
  /** Set when a scout produced the node. */
  source?: { scoutId: string | null; runId: string | null };
}
export interface DraftLink { from: string; to: string; kind?: string }

/**
 * Makes a model-written draft insertable instead of failing the whole generation over one bad line. insertDraft refuses
 * a draft with a missing parent, a repeated ref or a dangling link (right for imports, which must not be guessed at);
 * models produce these now and then, most often a parent written as the parent's title or as a ref they renamed.
 * - a node without a title is dropped, and its children move up to its parent;
 * - a node using reserved `root` or `parent` refs fails; missing refs and unreferenced duplicate refs get new unique refs;
 * - a parent or link endpoint naming a duplicated raw ref fails instead of guessing which node it meant;
 * - a parent that names a node's title (exactly one match) is turned into that node's ref; one that names nothing in
 *   the draft, the node itself or a node in a cycle hangs the node under the root, so nothing the model wrote is lost;
 * - a link whose ends cannot be identified, or that joins a node to itself, is dropped.
 * `repaired` counts the changes, for logs and tests.
 */
export function repairDraft(nodes: unknown, links: unknown = []): { nodes: DraftNode[]; links: DraftLink[]; repaired: number } {
  let repaired = 0;
  const norm = (t: string) => t.replace(/[\s，,、。.:：（）()]/g, '').toLowerCase();
  const input = (Array.isArray(nodes) ? nodes : []).filter((n) => n && typeof n === 'object') as Record<string, any>[];
  const rawRefCounts = new Map<string, number>();
  for (const raw of input) {
    if (typeof raw.ref !== 'string') continue;
    const ref = raw.ref.trim();
    if (ref === 'root' || ref === 'parent') throw new HttpError(400, 'MAP_DRAFT_REF', `地图草稿节点不能使用保留 ref「${ref}」`);
    if (ref) rawRefCounts.set(ref, (rawRefCounts.get(ref) ?? 0) + 1);
  }
  const ambiguousRawRefs = new Set([...rawRefCounts].filter(([, count]) => count > 1).map(([ref]) => ref));
  const uniqueRawRefs = new Map<string, string>();
  const droppedParent = new Map<string, unknown>();
  const kept: DraftNode[] = [];
  const used = new Set<string>(['root', 'parent']);
  let fresh = 0;
  for (const raw of input) {
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!title) { if (typeof raw.ref === 'string') droppedParent.set(raw.ref, raw.parent); repaired++; continue; }
    const rawRef = typeof raw.ref === 'string' ? raw.ref.trim() : '';
    let ref = rawRef;
    if (!ref || used.has(ref)) { do { ref = `fix${++fresh}`; } while (used.has(ref)); repaired++; }
    used.add(ref);
    if (rawRef && !ambiguousRawRefs.has(rawRef) && !uniqueRawRefs.has(rawRef)) uniqueRawRefs.set(rawRef, ref);
    kept.push({ ...(raw as DraftNode), ref, title, parent: typeof raw.parent === 'string' ? raw.parent.trim() : '' });
  }
  const refs = new Set(kept.map((n) => n.ref));
  const byTitle = new Map<string, string[]>();
  for (const n of kept) byTitle.set(norm(n.title), [...(byTitle.get(norm(n.title)) ?? []), n.ref]);
  const resolve = (endpoint: unknown, seen = new Set<string>()): string | null => {
    if (typeof endpoint !== 'string' || !endpoint.trim()) return null;
    const e = endpoint.trim();
    if (ambiguousRawRefs.has(e)) throw new HttpError(400, 'MAP_DRAFT_REF', `地图草稿引用了重复 ref「${e}」，无法确定对应节点`);
    if (uniqueRawRefs.has(e)) return uniqueRawRefs.get(e)!;
    if (e === 'root' || e === 'parent' || refs.has(e)) return e;
    // A dropped node's children belong to the dropped node's own parent.
    if (droppedParent.has(e) && !seen.has(e)) { seen.add(e); return resolve(droppedParent.get(e), seen); }
    const matches = byTitle.get(norm(e)) ?? [];
    return matches.length === 1 ? matches[0] : null;
  };
  for (const n of kept) {
    const parent = resolve(n.parent);
    const next = !parent || parent === n.ref ? 'root' : parent;
    if (next !== n.parent) { n.parent = next; repaired++; }
  }
  // Break cycles: a node whose ancestors lead back to itself hangs under the root.
  const byRef = new Map(kept.map((n) => [n.ref, n]));
  for (const n of kept) {
    const path = new Set<string>([n.ref]);
    let up = byRef.get(n.parent);
    while (up) {
      if (path.has(up.ref)) { n.parent = 'root'; repaired++; break; }
      path.add(up.ref);
      up = byRef.get(up.parent);
    }
  }
  const outLinks: DraftLink[] = [];
  for (const l of (Array.isArray(links) ? links : []) as Record<string, any>[]) {
    const from = resolve(l?.from), to = resolve(l?.to);
    if (!from || !to || from === to || from === 'root' || to === 'root' || from === 'parent' || to === 'parent') { repaired++; continue; }
    outLinks.push({ ...(l as DraftLink), from, to });
  }
  return { nodes: kept, links: outLinks, repaired };
}

/**
 * Inserts an AI- or import-produced flat node list under `parentId`. Refs are
 * validated and ordered by ancestry before writing; parent refs must resolve within this draft.
 */
export async function insertDraft(db: Db, mapId: string, mapKind: MapKind, parentId: string, draft: DraftNode[], links: DraftLink[] = [], client?: Queryable, imported = false, signal?: AbortSignal) {
  const refs = new Map<string, DraftNode>();
  for (const node of draft) {
    if (!node || typeof node.ref !== 'string' || !node.ref.trim() || node.ref === 'root' || node.ref === 'parent' || refs.has(node.ref)) {
      throw new HttpError(400, 'MAP_DRAFT_REF', '地图草稿的节点 ref 需要唯一，且不能使用 root 或 parent 保留名');
    }
    if (typeof node.parent !== 'string' || !node.parent) throw new HttpError(400, 'MAP_DRAFT_PARENT', '地图草稿的父节点引用无效，没有写入节点');
    if (typeof node.title !== 'string' || !node.title.trim()) throw new HttpError(400, 'MAP_DRAFT_TITLE', '地图草稿的每个节点需要非空标题，没有写入节点');
    refs.set(node.ref, node);
  }
  const children = new Map<string, DraftNode[]>();
  const ordered: DraftNode[] = [];
  for (const node of draft) {
    if (node.parent === 'root' || node.parent === 'parent') ordered.push(node);
    else {
      if (!refs.has(node.parent)) throw new HttpError(400, 'MAP_DRAFT_PARENT', `节点「${node.title}」引用的父节点不存在`);
      const siblings = children.get(node.parent) ?? [];
      siblings.push(node); children.set(node.parent, siblings);
    }
  }
  for (let i = 0; i < ordered.length; i++) ordered.push(...(children.get(ordered[i].ref) ?? []));
  if (ordered.length !== draft.length) throw new HttpError(400, 'MAP_DRAFT_CYCLE', '地图草稿存在循环父子关系，没有写入节点');
  const norm = (t: string) => t.replace(/[\s，,、。.:：（）()]/g, '').toLowerCase();
  const byTitleRefs = new Map<string, string[]>();
  for (const node of draft) {
    const title = norm(node.title);
    const matches = byTitleRefs.get(title) ?? [];
    matches.push(node.ref);
    byTitleRefs.set(title, matches);
  }
  // Title endpoints are a supported model alias, but only when they identify one draft node.
  // Reject bad endpoints before any inserts so callers with an outer transaction get the same guarantee.
  for (const link of links) {
    const resolve = (endpoint: unknown) => {
      if (typeof endpoint !== 'string' || !endpoint) return null;
      if (refs.has(endpoint)) return endpoint;
      const matches = byTitleRefs.get(norm(endpoint)) ?? [];
      if (matches.length !== 1) return null;
      return matches[0];
    };
    const from = resolve(link?.from), to = resolve(link?.to);
    if (!from || !to) throw new HttpError(400, 'MAP_DRAFT_LINK', '地图草稿的关系端点不存在或无法唯一识别，没有写入节点');
    if (from === to) throw new HttpError(400, 'MAP_DRAFT_LINK', '地图草稿的关系不能连接同一节点，没有写入节点');
  }
  const insert = async (c: Queryable) => {
    // Serialize only sibling merging within this map, retaining ordinary cross-map parallelism.
    if (!await one(c, 'SELECT id FROM maps WHERE id=$1 FOR UPDATE', [mapId])) throw notFound('地图');
    if (!await one(c, 'SELECT id FROM map_nodes WHERE id=$1 AND map_id=$2', [parentId, mapId])) throw notFound('地图父节点');
    const ids = new Map<string, string>([['root', parentId], ['parent', parentId]]);
    const counters = new Map<string, number>();
    const startRow = await one<{ max: number | null }>(c, 'SELECT max(position) AS max FROM map_nodes WHERE parent_id=$1', [parentId]);
    counters.set(parentId, (startRow?.max ?? -1) + 1);
    const allowed = new Set(nodeKinds[mapKind]);
    const base = today();
    const existing = new Map<string, Map<string, string>>();
    const childrenOf = async (id: string) => {
      if (!existing.has(id)) existing.set(id, new Map((await c.query('SELECT id, title FROM map_nodes WHERE parent_id=$1', [id])).rows.map((r) => [norm(r.title), r.id])));
      return existing.get(id)!;
    };
    for (const d of ordered) {
      if (signal?.aborted) throw new HttpError(499, 'CANCELLED', '运行已取消');
      const parent = ids.get(d.parent);
      if (!parent) throw new HttpError(400, 'MAP_DRAFT_PARENT', `节点「${d.title}」的父节点未能保存，没有改变原有层级`);
      // Re-generated branches merge into an existing sibling with the same title instead of duplicating it.
      const siblings = await childrenOf(parent);
      const same = siblings.get(norm(d.title));
      if (same) { ids.set(d.ref, same); continue; }
      if (!counters.has(parent)) {
        const last = await one<{ max: number | null }>(c, 'SELECT max(position) AS max FROM map_nodes WHERE parent_id=$1', [parent]);
        counters.set(parent, (last?.max ?? -1) + 1);
      }
      const position = counters.get(parent)!;
      counters.set(parent, position + 1);
      if (imported && d.kind && d.kind.length > 20) throw new HttpError(400, 'IMPORT_KIND', `节点类型「${d.kind}」超过 20 个字符，无法导入`);
      const kind = allowed.has(d.kind) || (imported && d.kind) ? d.kind : fallbackKind[mapKind];
      const data: Record<string, unknown> = {};
      if (d.estimate) data.estimate = d.estimate;
      if (d.level) data.level = d.level;
      if (d.source?.scoutId) data.source = d.source;
      if (d.resources?.length) data.resources = d.resources.slice(0, 8).map((r) => ({ title: r.title, url: r.url ?? '', type: r.type ?? 'article' }));
      if (d.keyResults?.length) data.keyResults = d.keyResults.slice(0, 5).map((k) => ({ id: crypto.randomUUID(), title: k.title, current: 0, target: k.target ?? 100, unit: k.unit ?? '%' }));
      const due = d.dueDate && isCalendarDate(d.dueDate) ? d.dueDate : typeof d.dueInDays === 'number' && d.dueInDays > 0 && d.dueInDays < 3650 ? addDays(base, Math.round(d.dueInDays)) : null;
      const status = d.status && ['todo', 'doing', 'done', 'skipped'].includes(d.status) ? d.status : 'todo';
      const row = await one<{ id: string }>(c,
        'INSERT INTO map_nodes(map_id,parent_id,position,kind,title,summary,due_date,data,status,notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
        [mapId, parent, position, kind, d.title.trim().slice(0, 200), (d.summary ?? '').slice(0, 2000), due, JSON.stringify(data), status, typeof d.notes === 'string' ? d.notes.slice(0, 100_000) : '']);
      ids.set(d.ref, row!.id);
      siblings.set(norm(d.title), row!.id);
    }
    // Models sometimes reference nodes by title instead of ref; accept both.
    const byTitle = new Map<string, string>();
    for (const d of draft) if (ids.has(d.ref)) byTitle.set(norm(d.title), ids.get(d.ref)!);
    for (const l of links) {
      const source = (ids.get(l.from) ?? byTitle.get(norm(l.from)))!, target = (ids.get(l.to) ?? byTitle.get(norm(l.to)))!;
      const linkKind = ['prerequisite', 'related', 'supports'].includes(l.kind ?? '') ? l.kind : 'prerequisite';
      if (linkKind === 'prerequisite') await checkPrerequisite(c, mapId, source, target);
      await c.query('INSERT INTO map_links(map_id,source_id,target_id,kind) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [mapId, source, target, linkKind]);
    }
    await c.query('UPDATE maps SET updated_at=now() WHERE id=$1', [mapId]);
    return [...ids.values()].filter((id) => id !== parentId);
  };
  return client ? insert(client) : tx(db, insert);
}

/** SM-2 spaced repetition update. grade: 0 (forgot) … 5 (perfect). */
export function reviewSchedule(current: { interval?: number; ease?: number; reps?: number } | undefined, grade: number) {
  const maxIntervalDays = 9_000_000;
  const maxEase = 10;
  const maxReps = Number.MAX_SAFE_INTEGER - 1;
  if (current != null && (typeof current !== 'object' || Array.isArray(current) ||
    (current.interval !== undefined && (typeof current.interval !== 'number' || !Number.isSafeInteger(current.interval) || current.interval < 0 || current.interval > maxIntervalDays)) ||
    (current.ease !== undefined && (typeof current.ease !== 'number' || !Number.isFinite(current.ease) || current.ease < 1.3 || current.ease > maxEase)) ||
    (current.reps !== undefined && (typeof current.reps !== 'number' || !Number.isSafeInteger(current.reps) || current.reps < 0 || current.reps > maxReps)))) {
    throw new HttpError(400, 'REVIEW_STATE_INVALID', '这个知识点的复习进度格式或数值范围无效，请修正或清除 data.review 后重新评分');
  }
  let interval = current?.interval ?? 0;
  let ease = current?.ease ?? 2.5;
  let reps = current?.reps ?? 0;
  if (grade < 3) { reps = 0; interval = 1; }
  else {
    reps += 1;
    interval = reps === 1 ? 1 : reps === 2 ? 6 : Math.round(interval * ease);
  }
  ease = Math.max(1.3, ease + (0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02)));
  return { interval, ease: Math.round(ease * 100) / 100, reps, due: addDays(today(), interval), lastGrade: grade, lastReviewed: today() };
}

/** Escape outline metadata characters without changing how Markdown renders the title. */
const outlineText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/#/g, '&#35;').replace(/📅/g, '&#128197;').replace(/\n/g, '&#10;');
const outlineValue = (value: string) => value.replace(/&(?:amp|lt|gt|#35|#128197|#10);/g, (entity) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&#35;': '#', '&#128197;': '📅', '&#10;': '\n' })[entity]!);

/** Markdown outline export compatible with Obsidian / Logseq / markmap. */
export function toMarkdown(map: ReturnType<typeof toMap>, nodes: ReturnType<typeof toNode>[]) {
  const children = new Map<string | null, typeof nodes>();
  for (const n of nodes) { const list = children.get(n.parentId) ?? []; list.push(n); children.set(n.parentId, list); }
  for (const list of children.values()) list.sort((a, b) => a.position - b.position);
  const mark: Record<string, string> = { todo: '[ ]', doing: '[/]', done: '[x]', skipped: '[-]' };
  const lines = [`# ${outlineText(map.title)}`, ''];
  if (map.description) lines.push(...map.description.split('\n').map((line) => `> ${line}`), '');
  const root = nodes.find((n) => !n.parentId);
  const pending = (root ? children.get(root.id) ?? [] : []).map((node) => ({ node, depth: 0 })).reverse();
  const visited = new Set<string>();
  while (pending.length) {
    const { node: n, depth } = pending.pop()!;
    if (visited.has(n.id)) throw new HttpError(400, 'MAP_CYCLE', '地图包含循环，无法导出');
    visited.add(n.id);
    // Kinds use a trailing hashtag for backwards compatibility. Only emit values
    // that can be represented unambiguously by the importer.
    if (n.kind && !/^[\w-]{1,20}$/.test(n.kind)) throw new HttpError(400, 'MAP_KIND_EXPORT', `节点类型「${n.kind}」无法导出为 Markdown`);
    const extras = [n.dueDate ? `📅 ${n.dueDate}` : '', n.kind ? `#${n.kind}` : ''].filter(Boolean).join(' ');
    lines.push(`${'  '.repeat(depth)}- ${mark[n.status]} ${outlineText(n.title)}${extras ? ` ${extras}` : ''}`);
    if (n.summary) lines.push(...n.summary.split('\n').map((line) => `${'  '.repeat(depth + 1)}> ${line}`));
    // Notes are free Markdown (headings, lists, code), so they go in a fenced 「note」 block that the importer reads
    // back as notes; the fence is longer than any backtick run inside. Notes used to be left out, so exporting a map
    // and importing it again lost them (2026-11-13).
    if (n.notes?.trim()) {
      const pad = '  '.repeat(depth + 1);
      const fence = '`'.repeat(Math.max(3, ...(n.notes.match(/`+/g) ?? []).map((run) => run.length + 1)));
      lines.push(`${pad}${fence}note`, ...n.notes.split('\n').map((line) => (line ? `${pad}${line}` : '')), `${pad}${fence}`);
    }
    for (const child of [...(children.get(n.id) ?? [])].reverse()) pending.push({ node: child, depth: depth + 1 });
  }
  return lines.join('\n');
}

/** Parses an indented markdown list (or headings) into a draft tree. */
export function fromMarkdown(markdown: string): { title: string; description: string; nodes: DraftNode[] } {
  const lines = markdown.replace(/\r/g, '').split('\n');
  let title = '';
  const description: string[] = [];
  let quotedDescription = false;
  const nodes: DraftNode[] = [];
  const stack: { indent: number; ref: string }[] = [];
  let counter = 0;
  // A fenced 「note」 block under a node is that node's notes, taken verbatim (see toMarkdown).
  let note: { fence: string; indent: string; lines: string[]; node: DraftNode } | null = null;
  for (const raw of lines) {
    if (note) {
      if (raw.trim() === note.fence) { note.node.notes = note.lines.join('\n'); note = null; }
      else note.lines.push(raw.startsWith(note.indent) ? raw.slice(note.indent.length) : raw.trimStart());
      continue;
    }
    const opening = raw.match(/^(\s*)(`{3,})note\s*$/);
    if (opening && nodes.length) { note = { fence: opening[2], indent: opening[1], lines: [], node: nodes.at(-1)! }; continue; }
    if (!raw.trim()) { if (title && !nodes.length && description.length && !quotedDescription) description.push(''); continue; }
    const quote = raw.match(/^(\s*)> ?(.*)$/);
    if (quote) {
      const last = nodes.at(-1);
      if (last) last.summary = last.summary !== undefined ? `${last.summary}\n${quote[2]}` : quote[2];
      else { quotedDescription = true; description.push(quote[2]); }
      continue;
    }
    const heading = raw.match(/^(#{1,6})\s+(.*)$/);
    const bullet = raw.match(/^(\s*)[-*+]\s+(?:\[(.)\]\s+)?(.*)$/);
    let indent: number, text: string, mark: string | undefined;
    if (heading) {
      if (heading[1].length === 1 && !title) { title = outlineValue(heading[2].trim()); continue; }
      indent = (heading[1].length - 2) * 2 - 100; text = heading[2];
    } else if (bullet) {
      indent = bullet[1].replace(/\t/g, '  ').length; text = bullet[3]; mark = bullet[2];
    } else {
      const last = nodes.at(-1);
      if (last && /^\s+\S/.test(raw)) last.summary = last.summary ? `${last.summary} ${raw.trim()}` : raw.trim();
      else if (!nodes.length && title) description.push(raw);
      continue;
    }
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    const ref = `m${counter++}`;
    const status: Record<string, NodeStatus> = { x: 'done', X: 'done', '/': 'doing', '-': 'skipped', ' ': 'todo' };
    const kindMatch = text.match(/\s#([\w-]+)\s*$/);
    const kind = kindMatch?.[1] ?? '';
    if (kindMatch) text = text.slice(0, kindMatch.index).trimEnd();
    const dueMatch = text.match(/\s📅\s*(\d{4}-\d{2}-\d{2})\s*$/);
    const due = dueMatch?.[1];
    if (due && !isCalendarDate(due)) throw new HttpError(400, 'IMPORT_DATE', `节点日期 ${due} 不是有效日历日期`);
    if (dueMatch) text = text.slice(0, dueMatch.index).trimEnd();
    nodes.push({ ref, parent: stack.at(-1)?.ref ?? 'root', kind, status: mark !== undefined ? status[mark] ?? 'todo' : undefined,
      title: outlineValue(text.trim()), ...(due ? { dueDate: due } : {}) });
    stack.push({ indent, ref });
  }
  // A note block that is never closed (a hand-edited or cut-off file) keeps what it collected instead of losing it.
  if (note) note.node.notes = note.lines.join('\n');
  return { title: title || nodes[0]?.title || '导入的地图', description: quotedDescription ? description.join('\n') : description.join('\n').trim(), nodes };
}
