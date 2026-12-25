import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;

beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

async function createMap(kind: 'life' | 'knowledge' | 'mind', title: string) {
  const res = await t.call('POST', '/api/maps', { kind, title });
  expect(res.status).toBe(200);
  const root = res.body.nodes.find((n: any) => !n.parentId);
  return { mapId: res.body.map.id as string, rootId: root.id as string, body: res.body };
}

async function addNode(mapId: string, parentId: string, title: string, extra: Record<string, unknown> = {}) {
  const res = await t.call('POST', `/api/maps/${mapId}/nodes`, { parentId, title, ...extra });
  expect(res.status).toBe(200);
  return res.body;
}

async function getNodes(mapId: string) {
  const res = await t.call('GET', `/api/maps/${mapId}`);
  expect(res.status).toBe(200);
  return res.body.nodes as any[];
}

describe('guards and validation', () => {
  it('health endpoint answers for loopback clients', async () => {
    expect((await t.call('GET', '/api/health')).body).toEqual({ ok: true });
  });

  it('rejects non-loopback clients with LOCAL_ONLY', async () => {
    const res = await t.call('GET', '/api/health', undefined, {}, '10.0.0.5');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('LOCAL_ONLY');
  });

  it('rejects a foreign Host header (DNS rebinding) even from loopback without an Origin', async () => {
    const res = await t.call('GET', '/api/backup', undefined, { host: 'evil.example:4311' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('HOST_REJECTED');
    for (const host of ['127.0.0.1:4311', 'localhost:4311', '[::1]:4311', 'LOCALHOST']) expect((await t.call('GET', '/api/health', undefined, { host })).status).toBe(200);
  });

  it('rejects browser writes from an unknown origin, allows the SunOS web origin', async () => {
    const bad = await t.call('POST', '/api/tasks', { title: 'x' }, { origin: 'http://evil.example' });
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('ORIGIN_REJECTED');
    const ok = await t.call('POST', '/api/tasks', { title: 'from web' }, { origin: 'http://127.0.0.1:4300' });
    expect(ok.status).toBe(200);
  });

  it('invalid bodies return VALIDATION_ERROR with field paths', async () => {
    const res = await t.call('POST', '/api/maps', { kind: 'bogus', title: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.fields.map((f: any) => f.path)).toContain('kind');
  });

  it('unknown map returns 404 NOT_FOUND', async () => {
    const res = await t.call('GET', '/api/maps/00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('maps CRUD', () => {
  it('creating a map also creates its root node with the kind-specific root type', async () => {
    const life = await createMap('life', '人生规划');
    expect(life.body.map).toMatchObject({ kind: 'life', title: '人生规划' });
    expect(life.body.nodes).toHaveLength(1);
    expect(life.body.nodes[0]).toMatchObject({ parentId: null, kind: 'vision', title: '人生规划' });

    const knowledge = await createMap('knowledge', 'Rust');
    expect(knowledge.body.nodes[0].kind).toBe('topic');
    const mind = await createMap('mind', 'Ideas');
    expect(mind.body.nodes[0].kind).toBe('idea');
  });

  it('child nodes default their kind from the parent and append positions', async () => {
    const { mapId, rootId } = await createMap('life', 'Life A');
    const first = await addNode(mapId, rootId, '健康');
    const second = await addNode(mapId, rootId, '事业');
    expect(first).toMatchObject({ parentId: rootId, kind: 'area', position: 0 });
    expect(second.position).toBe(1);
  });

  it('PATCH node status updates progress of the root', async () => {
    const { mapId, rootId } = await createMap('life', 'Life B');
    const health = await addNode(mapId, rootId, '健康');
    await addNode(mapId, rootId, '事业');
    const patched = await t.call('PATCH', `/api/maps/${mapId}/nodes/${health.id}`, { status: 'done' });
    expect(patched.status).toBe(200);
    expect(patched.body.status).toBe('done');
    const root = (await getNodes(mapId)).find((n) => n.id === rootId);
    expect(root.progress).toEqual({ done: 1, total: 2 });
    expect(root.progress).toBeDefined();
  });

  it('list endpoint filters by archived and includes stats', async () => {
    const { mapId, rootId } = await createMap('mind', 'Stats map');
    await addNode(mapId, rootId, 'a');
    const list = await t.call('GET', '/api/maps?archived=false');
    const item = list.body.items.find((m: any) => m.id === mapId);
    expect(item.stats).toMatchObject({ nodes: 2, done: 0 });
    await t.call('PATCH', `/api/maps/${mapId}`, { archived: true });
    const active = await t.call('GET', '/api/maps?archived=false');
    expect(active.body.items.some((m: any) => m.id === mapId)).toBe(false);
  });

  it('renaming a map renames its root node', async () => {
    const { mapId, rootId } = await createMap('knowledge', 'Old name');
    await t.call('PATCH', `/api/maps/${mapId}`, { title: 'New name' });
    const root = (await getNodes(mapId)).find((n) => n.id === rootId);
    expect(root.title).toBe('New name');
  });

  it('markdown export contains the outline', async () => {
    const { mapId, rootId } = await createMap('life', '导出');
    await addNode(mapId, rootId, '子项');
    const res = await t.call('GET', `/api/maps/${mapId}/export`);
    expect(res.status).toBe(200);
    expect(res.raw).toContain('# 导出');
    expect(res.raw).toContain('- [ ] 子项');
  });

  it('deleting a map removes it', async () => {
    const { mapId } = await createMap('mind', 'Doomed');
    expect((await t.call('DELETE', `/api/maps/${mapId}`)).status).toBe(200);
    expect((await t.call('GET', `/api/maps/${mapId}`)).status).toBe(404);
  });
});

describe('maps: moves, reordering and deletes', () => {
  it('moves a node under a sibling', async () => {
    const { mapId, rootId } = await createMap('life', 'Move');
    const a = await addNode(mapId, rootId, 'A');
    const b = await addNode(mapId, rootId, 'B');
    const res = await t.call('PATCH', `/api/maps/${mapId}/nodes/${b.id}`, { parentId: a.id });
    expect(res.status).toBe(200);
    expect(res.body.parentId).toBe(a.id);
  });

  it('moving a node under its own descendant is rejected with MOVE_CYCLE', async () => {
    const { mapId, rootId } = await createMap('life', 'Cycle');
    const a = await addNode(mapId, rootId, 'A');
    const b = await addNode(mapId, a.id, 'B');
    const res = await t.call('PATCH', `/api/maps/${mapId}/nodes/${a.id}`, { parentId: b.id });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('MOVE_CYCLE');
  });

  it('moving a node under itself is rejected', async () => {
    const { mapId, rootId } = await createMap('life', 'Self');
    const a = await addNode(mapId, rootId, 'A');
    const res = await t.call('PATCH', `/api/maps/${mapId}/nodes/${a.id}`, { parentId: a.id });
    expect(res.body.error.code).toBe('MOVE_CYCLE');
  });

  it('reordering within a parent shifts the siblings', async () => {
    const { mapId, rootId } = await createMap('life', 'Reorder');
    const c1 = await addNode(mapId, rootId, 'C1');
    const c2 = await addNode(mapId, rootId, 'C2');
    const c3 = await addNode(mapId, rootId, 'C3');
    const res = await t.call('PATCH', `/api/maps/${mapId}/nodes/${c3.id}`, { position: 0 });
    expect(res.status).toBe(200);
    const order = (await getNodes(mapId)).filter((n) => n.parentId === rootId).sort((x, y) => x.position - y.position).map((n) => n.title);
    expect(order).toEqual(['C3', 'C1', 'C2']);
    expect([c1, c2].length).toBe(2);
  });

  it('deleting a node compacts sibling positions', async () => {
    const { mapId, rootId } = await createMap('life', 'Compact');
    const x0 = await addNode(mapId, rootId, 'X0');
    await addNode(mapId, rootId, 'X1');
    await addNode(mapId, rootId, 'X2');
    expect((await t.call('DELETE', `/api/maps/${mapId}/nodes/${x0.id}`)).status).toBe(200);
    const siblings = (await getNodes(mapId)).filter((n) => n.parentId === rootId).sort((x, y) => x.position - y.position);
    expect(siblings.map((n) => [n.title, n.position])).toEqual([['X1', 0], ['X2', 1]]);
  });

  it('deleting a node also deletes its subtree', async () => {
    const { mapId, rootId } = await createMap('life', 'Subtree');
    const parent = await addNode(mapId, rootId, 'P');
    await addNode(mapId, parent.id, 'child');
    await t.call('DELETE', `/api/maps/${mapId}/nodes/${parent.id}`);
    const titles = (await getNodes(mapId)).map((n) => n.title);
    expect(titles).toEqual(['Subtree']);
  });

  it('the root node cannot be deleted or moved', async () => {
    const { mapId, rootId } = await createMap('life', 'Root guard');
    const other = await addNode(mapId, rootId, 'other');
    const del = await t.call('DELETE', `/api/maps/${mapId}/nodes/${rootId}`);
    expect(del.status).toBe(400);
    expect(del.body.error.code).toBe('ROOT_UNDELETABLE');
    const move = await t.call('PATCH', `/api/maps/${mapId}/nodes/${rootId}`, { parentId: other.id });
    expect(move.body.error.code).toBe('ROOT_IMMOVABLE');
  });
});

describe('node <-> task status sync', () => {
  it('creating a task from a node links them and marks the node doing', async () => {
    const { mapId, rootId } = await createMap('life', 'Sync A');
    const node = await addNode(mapId, rootId, '写代码');
    const res = await t.call('POST', `/api/maps/${mapId}/nodes/${node.id}/task`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBeTruthy();
    const linked = (await getNodes(mapId)).find((n) => n.id === node.id);
    expect(linked.status).toBe('doing');
    expect(linked.task).toEqual({ id: res.body.id, status: 'todo' });
    const dup = await t.call('POST', `/api/maps/${mapId}/nodes/${node.id}/task`);
    expect(dup.status).toBe(200);
    expect(dup.body.id).toBe(res.body.id);
  });

  it('task status done marks the linked node done', async () => {
    const { mapId, rootId } = await createMap('life', 'Sync B');
    const node = await addNode(mapId, rootId, '任务到节点');
    const task = (await t.call('POST', `/api/maps/${mapId}/nodes/${node.id}/task`)).body;
    const res = await t.call('PATCH', `/api/tasks/${task.id}`, { status: 'done' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('done');
    const linked = (await getNodes(mapId)).find((n) => n.id === node.id);
    expect(linked.status).toBe('done');
  });

  it('node status changes propagate to the linked task (done, todo, doing)', async () => {
    const { mapId, rootId } = await createMap('life', 'Sync C');
    const node = await addNode(mapId, rootId, '节点到任务');
    const task = (await t.call('POST', `/api/maps/${mapId}/nodes/${node.id}/task`)).body;
    const taskStatus = async () => (await t.db.query('SELECT status FROM tasks WHERE id=$1', [task.id])).rows[0].status;

    await t.call('PATCH', `/api/maps/${mapId}/nodes/${node.id}`, { status: 'done' });
    expect(await taskStatus()).toBe('done');
    await t.call('PATCH', `/api/maps/${mapId}/nodes/${node.id}`, { status: 'todo' });
    expect(await taskStatus()).toBe('todo');
    await t.call('PATCH', `/api/maps/${mapId}/nodes/${node.id}`, { status: 'done' });
    await t.call('PATCH', `/api/maps/${mapId}/nodes/${node.id}`, { status: 'doing' });
    expect(await taskStatus()).toBe('todo');
  });
});

describe('tasks views and counts', () => {
  let overdue = '';
  let todayTask = '';
  let future = '';
  let someday = '';

  beforeAll(async () => {
    overdue = (await t.call('POST', '/api/tasks', { title: '逾期', dueDate: addDays(today(), -1) })).body.id;
    todayTask = (await t.call('POST', '/api/tasks', { title: '今天', dueDate: today() })).body.id;
    future = (await t.call('POST', '/api/tasks', { title: '以后', dueDate: addDays(today(), 3) })).body.id;
    someday = (await t.call('POST', '/api/tasks', { title: '某天', notes: 'keep me', priority: 2 })).body.id;
  });

  it('today view returns overdue and due-today tasks only', async () => {
    const ids = (await t.call('GET', '/api/tasks?view=today')).body.items.map((x: any) => x.id);
    expect(ids).toEqual(expect.arrayContaining([overdue, todayTask]));
    expect(ids).not.toContain(future);
    expect(ids).not.toContain(someday);
  });

  it('upcoming and someday views partition the open tasks', async () => {
    const upcoming = (await t.call('GET', '/api/tasks?view=upcoming')).body.items.map((x: any) => x.id);
    const later = (await t.call('GET', '/api/tasks?view=someday')).body.items.map((x: any) => x.id);
    expect(upcoming).toContain(future);
    expect(later).toContain(someday);
  });

  it('counts match the view lengths', async () => {
    const counts = (await t.call('GET', '/api/tasks?view=open')).body.counts;
    const len = async (view: string) => (await t.call('GET', `/api/tasks?view=${view}`)).body.items.length;
    expect(counts.today).toBe(await len('today'));
    expect(counts.upcoming).toBe(await len('upcoming'));
    expect(counts.someday).toBe(await len('someday'));
    expect(counts.open).toBe(counts.today + counts.upcoming + counts.someday);
    expect(counts.done).toBe(await len('done'));
  });

  it('completing a task moves it to the done view and updates counts', async () => {
    const before = (await t.call('GET', '/api/tasks?view=open')).body.counts;
    await t.call('PATCH', `/api/tasks/${todayTask}`, { status: 'done' });
    const done = await t.call('GET', '/api/tasks?view=done');
    expect(done.body.items.map((x: any) => x.id)).toContain(todayTask);
    expect(done.body.counts.done).toBe(before.done + 1);
    expect(done.body.counts.today).toBe(before.today - 1);
  });

  it('snoozing a task moves its due date forward', async () => {
    const res = await t.call('PATCH', `/api/tasks/${overdue}`, { snoozeDays: 2 });
    expect(res.body.dueDate).toBe(addDays(today(), 2));
  });

  // BUG (see report): taskInput.partial() keeps the .default('') / .default(0) of notes and priority,
  // so a PATCH that omits them overwrites the stored values with the defaults.
  it('a partial PATCH that only changes the title keeps notes and priority', async () => {
    const res = await t.call('PATCH', `/api/tasks/${someday}`, { title: '某天（改名）' });
    expect(res.body.title).toBe('某天（改名）');
    expect(res.body.notes).toBe('keep me');
    expect(res.body.priority).toBe(2);
  });

  it('task deletion and title validation', async () => {
    expect((await t.call('POST', '/api/tasks', { title: '' })).status).toBe(400);
    expect((await t.call('DELETE', `/api/tasks/${future}`)).status).toBe(200);
    const ids = (await t.call('GET', '/api/tasks?view=open')).body.items.map((x: any) => x.id);
    expect(ids).not.toContain(future);
  });
});

describe('journal', () => {
  const yesterday = addDays(today(), -1);
  let entryId = '';

  it('creates an entry with explicit date, kind and data', async () => {
    const res = await t.call('POST', '/api/journal', { date: yesterday, kind: 'sleep', title: '昨晚', body: '7 小时', data: { hours: 7 } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ date: yesterday, kind: 'sleep', title: '昨晚', body: '7 小时', data: { hours: 7 } });
    entryId = res.body.id;
  });

  it('defaults to today and kind note', async () => {
    const res = await t.call('POST', '/api/journal', { body: 'plain note' });
    expect(res.body).toMatchObject({ date: today(), kind: 'note' });
  });

  it('lists by date range and by kind', async () => {
    const range = await t.call('GET', `/api/journal?from=${addDays(yesterday, -1)}&to=${yesterday}`);
    expect(range.body.items.map((e: any) => e.id)).toEqual([entryId]);
    const byKind = await t.call('GET', '/api/journal?kind=sleep');
    expect(byKind.body.items.every((e: any) => e.kind === 'sleep')).toBe(true);
    expect(byKind.body.items.map((e: any) => e.id)).toContain(entryId);
  });

  // BUG (see report): entryInput.partial() keeps the .default() values, so PATCH {title} silently
  // resets kind to 'note', body to '' and data to {} (data loss on every partial edit).
  it('a partial PATCH keeps the other fields untouched', async () => {
    const res = await t.call('PATCH', `/api/journal/${entryId}`, { title: '改标题' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: '改标题', kind: 'sleep', body: '7 小时', data: { hours: 7 } });
  });

  it('PATCH replaces data when given', async () => {
    const res = await t.call('PATCH', `/api/journal/${entryId}`, { data: { hours: 8 } });
    expect(res.body.data).toEqual({ hours: 8 });
  });

  it('deletes an entry', async () => {
    expect((await t.call('DELETE', `/api/journal/${entryId}`)).status).toBe(200);
    const range = await t.call('GET', `/api/journal?from=${yesterday}&to=${yesterday}`);
    expect(range.body.items.map((e: any) => e.id)).not.toContain(entryId);
  });
});

describe('inbox', () => {
  let ids: string[] = [];

  beforeAll(async () => {
    const rows = await t.db.query(
      "INSERT INTO inbox_items(title,body,source) VALUES ('一','a','system'),('二','b','system'),('三','c','system') RETURNING id",
    );
    ids = rows.rows.map((r: any) => r.id);
  });

  it('lists items newest first with the unread count', async () => {
    const res = await t.call('GET', '/api/inbox');
    expect(res.body.items).toHaveLength(3);
    expect(res.body.unread).toBe(3);
  });

  it('marks one item read and unread again', async () => {
    expect((await t.call('PATCH', `/api/inbox/${ids[0]}`, { read: true })).status).toBe(200);
    expect((await t.call('GET', '/api/inbox')).body.unread).toBe(2);
    await t.call('PATCH', `/api/inbox/${ids[0]}`, { read: false });
    expect((await t.call('GET', '/api/inbox')).body.unread).toBe(3);
  });

  it('filter=unread excludes read items', async () => {
    await t.call('PATCH', `/api/inbox/${ids[1]}`, { read: true });
    const res = await t.call('GET', '/api/inbox?filter=unread');
    expect(res.body.items.map((i: any) => i.id)).not.toContain(ids[1]);
    expect(res.body.items).toHaveLength(2);
  });

  it('read-all clears the unread count', async () => {
    expect((await t.call('POST', '/api/inbox/read-all')).status).toBe(200);
    expect((await t.call('GET', '/api/inbox')).body.unread).toBe(0);
  });

  it('rejects a non-boolean read flag and deletes items', async () => {
    expect((await t.call('PATCH', `/api/inbox/${ids[2]}`, { read: 'yes' })).status).toBe(400);
    expect((await t.call('DELETE', `/api/inbox/${ids[2]}`)).status).toBe(200);
    expect((await t.call('GET', '/api/inbox')).body.items.map((i: any) => i.id)).not.toContain(ids[2]);
  });
});

describe('dashboard and search', () => {
  it('dashboard has the documented shape', async () => {
    const res = await t.call('GET', '/api/dashboard');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['attention', 'completed', 'date', 'inbox', 'journal', 'maps', 'name', 'profileNameInvalid', 'reviews', 'tasks', 'workflows'].sort());
    expect(Array.isArray(res.body.attention)).toBe(true);
    expect(typeof res.body.profileNameInvalid).toBe('boolean');
    expect(res.body.date).toBe(today());
    expect(typeof res.body.completed.today).toBe('number');
    expect(typeof res.body.completed.week).toBe('number');
    expect(Array.isArray(res.body.maps)).toBe(true);
    expect(res.body.maps[0].stats).toBeDefined();
  });

  it('dashboard lists due tasks and due review cards', async () => {
    await t.call('POST', '/api/tasks', { title: '首页可见', dueDate: today() });
    const { mapId, rootId } = await createMap('knowledge', 'Dash knowledge');
    const card = await addNode(mapId, rootId, 'Ownership');
    await t.call('PATCH', `/api/maps/${mapId}/nodes/${card.id}`, { data: { review: { interval: 1, ease: 2.5, reps: 1, due: addDays(today(), -2) } } });
    const res = await t.call('GET', '/api/dashboard');
    expect(res.body.tasks.map((x: any) => x.title)).toContain('首页可见');
    expect(res.body.reviews.map((r: any) => r.title)).toContain('Ownership');
  });

  it('search returns maps, nodes, tasks and journal entries for a term', async () => {
    const term = 'zqxsearch';
    const { mapId, rootId } = await createMap('mind', `${term} map`);
    await addNode(mapId, rootId, `${term} node`);
    await t.call('POST', '/api/tasks', { title: `${term} task` });
    await t.call('POST', '/api/journal', { body: `${term} journal` });
    const res = await t.call('GET', `/api/search?q=${term}`);
    const types = res.body.items.map((i: any) => i.type);
    expect(types).toEqual(expect.arrayContaining(['map', 'node', 'task', 'journal']));
    const node = res.body.items.find((i: any) => i.type === 'node');
    expect(node.href).toBe(`/maps/${mapId}?node=${node.id}`);
  });

  it('empty query returns no items and LIKE wildcards are escaped', async () => {
    expect((await t.call('GET', '/api/search?q=')).body).toEqual({ items: [] });
    expect((await t.call('GET', '/api/search?q=%25')).body.items).toEqual([]);
  });
});
