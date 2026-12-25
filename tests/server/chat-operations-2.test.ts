import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { trainingItems } from '../../apps/server/src/routes/training.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Training check-ins, learned map nodes, and the set action of update_tasks, proposed by the chat agent.
// The model is stubbed; each step is a reply, or a function of the request sent. Same helpers as chat-operations.test.ts.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_ops2' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const QUESTION = '帮我处理一下这件事';
const uid = Math.random().toString(36).slice(2, 8);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lookup = (type: string, ref = 'me') => ({ reply: '', proposals: [], lookups: [{ type, ref }] });

type Step = unknown | ((req: any) => unknown);

/** The text of the last user message the model was sent. */
function lastUser(req: any): string {
  const users = (req.messages as { role: string; content: string }[]).filter((m) => m.role === 'user');
  return users[users.length - 1]?.content ?? '';
}
/** Everything the model was sent (system prompt included, which is not one of the messages). */
const allText = (req: any): string => JSON.stringify(req);

// A ref is only visible in the lookup turn. Remember it, so a repair turn (which no longer carries the lookup text) can reuse it.
const seenRefs = new Map<string, string>();
/** Finds the ref the lookup text gave to a line that starts with this text, e.g. 「[t3] 某待办（」. */
function refOf(req: any, text: string, prefix: 't'): string {
  const m = lastUser(req).match(new RegExp(`\\[(${prefix}\\d+)\\] ${esc(text)}（`));
  if (m) seenRefs.set(`${prefix}:${text}`, m[1]!);
  const ref = seenRefs.get(`${prefix}:${text}`);
  if (!ref) throw new Error(`no ${prefix} ref for ${text} in the lookup text`);
  return ref;
}
/** A map ref from the context list, e.g. 「m2「某地图」」. */
function mapRefOf(req: any, title: string): string {
  const m = allText(req).match(new RegExp(`(m\\d+)「${esc(title)}」`));
  if (!m) throw new Error(`no map ref for ${title} in the context`);
  return m[1]!;
}
/** A node ref from an outline lookup line, e.g. 「- (n4) 某节点 [」. */
function nodeRefOf(req: any, title: string): string {
  const key = `n:${title}`;
  const m = allText(req).match(new RegExp(`\\((n\\d+)\\) ${esc(title)} \\[`));
  if (m) seenRefs.set(key, m[1]!);
  const ref = seenRefs.get(key);
  if (!ref) throw new Error(`no node ref for ${title} in the outline lookup`);
  return ref;
}

/** Sends one message with the model stubbed. Steps are used in order; the last one repeats (repair turns). */
async function chat(steps: Step[], execution: 'review' | 'auto' = 'review', question = QUESTION) {
  const seen: any[] = [];
  let i = 0;
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    seen.push(req);
    const step = steps[Math.min(i++, steps.length - 1)];
    return answer(typeof step === 'function' ? step(req) : step) as any;
  });
  try {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: question, execution });
    expect(sent.status).toBe(200);
    return { message: sent.body.assistant as any, seen };
  } finally {
    spy.mockRestore();
  }
}

const apply = (messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/apply`);
const getMessage = async (messageId: string) => (await t.call('GET', `/api/chat/messages/${messageId}`)).body;
const kindsOf = (message: any, kind: string) => (message.proposals ?? []).filter((p: any) => p.kind === kind);

async function insertTask(title: string, dueInDays: number | null, status = 'todo'): Promise<string> {
  const r = await t.db.query('INSERT INTO tasks(title,status,due_date) VALUES ($1,$2,$3) RETURNING id', [title, status, dueInDays === null ? null : addDays(today(), dueInDays)]);
  return r.rows[0].id as string;
}

/** A knowledge map with one root and two children; returns ids. */
async function insertMap(title: string): Promise<{ mapId: string; rootId: string; aId: string; bId: string }> {
  const mapId = (await t.db.query("INSERT INTO maps(kind,title,description) VALUES ('knowledge',$1,'') RETURNING id", [title])).rows[0].id as string;
  const rootId = (await t.db.query("INSERT INTO map_nodes(map_id,title,summary,position) VALUES ($1,$2,'',0) RETURNING id", [mapId, `根 ${title}`])).rows[0].id as string;
  const aId = (await t.db.query("INSERT INTO map_nodes(map_id,parent_id,title,summary,position) VALUES ($1,$2,$3,'第一个知识点',0) RETURNING id", [mapId, rootId, `${title} 甲`])).rows[0].id as string;
  const bId = (await t.db.query("INSERT INTO map_nodes(map_id,parent_id,title,summary,position) VALUES ($1,$2,$3,'第二个知识点',1) RETURNING id", [mapId, rootId, `${title} 乙`])).rows[0].id as string;
  return { mapId, rootId, aId, bId };
}

const trainingToday = async () => (await t.call('GET', '/api/training')).body.today;

describe('check_training', () => {
  it('1: a mechanism item with a note is offered as pending; applying it marks today done with that note', async () => {
    const note = `ops2 ${uid} 弄懂了复利的基数效应`;
    const { message } = await chat([{ reply: '好，记上今天的修炼。', proposals: [{ kind: 'check_training', title: '勾选修炼', args: { item: 'mechanism', note } }], lookups: [] }]);
    expect(message.proposals).toHaveLength(1);
    const p = message.proposals[0];
    expect(p.kind).toBe('check_training');
    expect(p.status).toBe('pending');
    const changes = p.changes.join('\n');
    expect(changes).toContain(trainingItems.find((i) => i.id === 'mechanism')!.label);
    expect(changes).toContain(note);

    expect((await apply(message.id, 0)).status).toBe(200);
    const item = (await trainingToday()).items.find((i: any) => i.id === 'mechanism');
    expect(item.done).toBe(true);
    expect(item.note).toBe(note);
    expect((await getMessage(message.id)).proposals[0].status).toBe('applied');
  });

  it('2: a missing or blank note and an unknown item id are rejected, and nothing is stored', async () => {
    const missing = await chat([{ reply: '好', proposals: [{ kind: 'check_training', title: '勾选', args: { item: 'bias' } }], lookups: [] }]);
    expect(kindsOf(missing.message, 'check_training')).toHaveLength(0);
    expect(missing.message.content).toContain('无法执行');

    const blank = await chat([{ reply: '好', proposals: [{ kind: 'check_training', title: '勾选', args: { item: 'bias', note: '   ' } }], lookups: [] }]);
    expect(kindsOf(blank.message, 'check_training')).toHaveLength(0);
    expect(blank.message.content).toContain('无法执行');

    const unknown = await chat([{ reply: '好', proposals: [{ kind: 'check_training', title: '勾选', args: { item: 'nonsense', note: `ops2 ${uid} 未知项` } }], lookups: [] }]);
    expect(kindsOf(unknown.message, 'check_training')).toHaveLength(0);
    expect(unknown.message.content).toContain('无法执行');

    const day = await trainingToday();
    expect(day.items.find((i: any) => i.id === 'bias').done).toBe(false);
    const { rows } = await t.db.query("SELECT manual FROM training_days WHERE day=$1", [today()]);
    expect(rows[0]?.manual?.bias ?? null).toBeNull();
  });

  it('3: the training lookup shows each of the six item ids in square brackets', async () => {
    expect(trainingItems).toHaveLength(6);
    const { seen } = await chat([lookup('training'), { reply: '今天还差这些。', proposals: [], lookups: [] }]);
    const text = lastUser(seen[1]);
    for (const item of trainingItems) {
      expect(text).toContain(`[${item.id}]`);
    }
  });
});

describe('mark_learned', () => {
  it('4: the outline lookup gives the node refs; marking a child learned is applied and the node is done in the database', async () => {
    const title = `ops2 地图甲 ${uid}`;
    const { mapId, aId } = await insertMap(title);
    const { message, seen } = await chat([
      (req) => ({ reply: '', proposals: [], lookups: [{ type: 'map_outline', ref: mapRefOf(req, title) }] }),
      (req) => ({ reply: '好，标记学完。', proposals: [{ kind: 'mark_learned', title: '学完甲', args: { map: mapRefOf(req, title), node: nodeRefOf(req, `${title} 甲`) } }], lookups: [] }),
    ]);
    expect(seen).toHaveLength(2);
    expect(message.proposals).toHaveLength(1);
    expect(message.proposals[0].kind).toBe('mark_learned');
    expect(message.proposals[0].changes.join('\n')).toContain(`${title} 甲`);

    expect((await apply(message.id, 0)).status).toBe(200);
    const row = (await t.db.query('SELECT status FROM map_nodes WHERE id=$1', [aId])).rows[0];
    expect(row.status).toBe('done');
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.href).toContain(`/maps/${mapId}`);
  });

  it('5: the root, a node already done, a node from another map, and unknown refs are all rejected', async () => {
    const title = `ops2 地图乙 ${uid}`;
    const other = `ops2 地图丙 ${uid}`;
    const { mapId, rootId } = await insertMap(title);
    const { mapId: otherMapId, aId: otherNode } = await insertMap(other);
    const lookups = [
      (req: any) => ({ reply: '', proposals: [], lookups: [{ type: 'map_outline', ref: mapRefOf(req, title) }, { type: 'map_outline', ref: mapRefOf(req, other) }] }),
    ];

    const root = await chat([...lookups, (req) => ({ reply: '好', proposals: [{ kind: 'mark_learned', title: '根', args: { map: mapRefOf(req, title), node: nodeRefOf(req, `根 ${title}`) } }], lookups: [] })]);
    expect(kindsOf(root.message, 'mark_learned')).toHaveLength(0);
    expect(root.message.content).toContain('无法执行');
    expect((await t.db.query('SELECT status FROM map_nodes WHERE id=$1', [rootId])).rows[0].status).not.toBe('done');

    await t.db.query("UPDATE map_nodes SET status='done' WHERE map_id=$1 AND title=$2", [mapId, `${title} 乙`]);
    const done = await chat([...lookups, (req) => ({ reply: '好', proposals: [{ kind: 'mark_learned', title: '已学', args: { map: mapRefOf(req, title), node: nodeRefOf(req, `${title} 乙`) } }], lookups: [] })]);
    expect(kindsOf(done.message, 'mark_learned')).toHaveLength(0);
    expect(done.message.content).toContain('无法执行');

    const crossMap = await chat([...lookups, (req) => ({ reply: '好', proposals: [{ kind: 'mark_learned', title: '跨图', args: { map: mapRefOf(req, title), node: nodeRefOf(req, `${other} 甲`) } }], lookups: [] })]);
    expect(kindsOf(crossMap.message, 'mark_learned')).toHaveLength(0);
    expect(crossMap.message.content).toContain('无法执行');
    expect((await t.db.query('SELECT status FROM map_nodes WHERE id=$1', [otherNode])).rows[0].status).not.toBe('done');

    const unknown = await chat([{ reply: '好', proposals: [{ kind: 'mark_learned', title: '不存在', args: { map: 'm99', node: 'n99' } }], lookups: [] }]);
    expect(kindsOf(unknown.message, 'mark_learned')).toHaveLength(0);
    expect(unknown.message.content).toContain('无法执行');
    void otherMapId;
  });
});

describe('update_tasks set', () => {
  it('6: important true sets priority 1; important false on a priority-1 task sets it back to 0', async () => {
    const upTitle = `ops2 ${uid} 标重要`;
    const downTitle = `ops2 ${uid} 取消重要`;
    const upId = await insertTask(upTitle, 0);
    const downId = await insertTask(downTitle, 0);
    await t.db.query('UPDATE tasks SET priority=1 WHERE id=$1', [downId]);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '调整重要', args: { items: [
        { task: refOf(req, upTitle, 't'), action: 'set', important: true },
        { task: refOf(req, downTitle, 't'), action: 'set', important: false },
      ] } }], lookups: [] }),
    ]);
    expect(message.proposals[0].changes.join('\n')).toContain('标为重要');
    expect(message.proposals[0].changes.join('\n')).toContain('取消重要');
    expect((await apply(message.id, 0)).status).toBe(200);
    expect((await t.db.query('SELECT priority FROM tasks WHERE id=$1', [upId])).rows[0].priority).toBe(1);
    expect((await t.db.query('SELECT priority FROM tasks WHERE id=$1', [downId])).rows[0].priority).toBe(0);
  });

  it('7: value consume is stored; GET shows valueKind consume, valueAuto false, and the task keeps its other meta', async () => {
    const title = `ops2 ${uid} 归为消耗`;
    const id = await insertTask(title, 0);
    await t.db.query(`UPDATE tasks SET meta='{"keepMe":"yes"}'::jsonb WHERE id=$1`, [id]);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '归类', args: { items: [{ task: refOf(req, title, 't'), action: 'set', value: 'consume' }] } }], lookups: [] }),
    ]);
    expect(message.proposals[0].changes.join('\n')).toContain('归为消耗');
    expect((await apply(message.id, 0)).status).toBe(200);
    const got = (await t.call('GET', `/api/tasks/${id}`)).body;
    expect(got.valueKind).toBe('consume');
    expect(got.valueAuto).toBe(false);
    expect(got.meta.keepMe).toBe('yes');
    expect(got.meta.value).toBe('consume');
  });

  it('8: set without important or value, value 首 fun, and important as the string "true" alone are rejected', async () => {
    const title = `ops2 ${uid} 校验 set`;
    const id = await insertTask(title, 0);
    const cases: any[][] = [
      [{ action: 'set' }],
      [{ action: 'set', value: 'fun' }],
      [{ action: 'set', important: 'true' }],
    ];
    for (const items of cases) {
      const { message } = await chat([
        lookup('tasks'),
        (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '改', args: { items: items.map((i) => ({ ...i, task: refOf(req, title, 't') })) } }], lookups: [] }),
      ]);
      expect(kindsOf(message, 'update_tasks'), JSON.stringify(items)).toHaveLength(0);
      expect(message.content).toContain('无法执行');
    }
    const row = (await t.db.query('SELECT priority, status FROM tasks WHERE id=$1', [id])).rows[0];
    expect(row).toEqual({ priority: 0, status: 'todo' });
  });

  it('8b: important "true" together with a valid value is accepted; the string does not set priority', async () => {
    const title = `ops2 ${uid} 字符串加值`;
    const id = await insertTask(title, 0);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '改', args: { items: [{ task: refOf(req, title, 't'), action: 'set', important: 'true', value: 'maintain' }] } }], lookups: [] }),
    ]);
    expect(kindsOf(message, 'update_tasks')).toHaveLength(1);
    expect((await apply(message.id, 0)).status).toBe(200);
    expect((await t.db.query('SELECT priority FROM tasks WHERE id=$1', [id])).rows[0].priority).toBe(0);
    expect((await t.call('GET', `/api/tasks/${id}`)).body.valueKind).toBe('maintain');
  });

  it('9: one proposal with done, set and reschedule on three tasks applies all three and says 3', async () => {
    const aTitle = `ops2 ${uid} 三项甲`;
    const bTitle = `ops2 ${uid} 三项乙`;
    const cTitle = `ops2 ${uid} 三项丙`;
    const aId = await insertTask(aTitle, 0);
    const bId = await insertTask(bTitle, 0);
    const cId = await insertTask(cTitle, 0);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '三项', args: { items: [
        { task: refOf(req, aTitle, 't'), action: 'done' },
        { task: refOf(req, bTitle, 't'), action: 'set', important: true },
        { task: refOf(req, cTitle, 't'), action: 'reschedule', dueInDays: 4 },
      ] } }], lookups: [] }),
    ]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.message).toContain('3');
    expect((await t.db.query('SELECT status FROM tasks WHERE id=$1', [aId])).rows[0].status).toBe('done');
    expect((await t.db.query('SELECT priority FROM tasks WHERE id=$1', [bId])).rows[0].priority).toBe(1);
    expect((await t.db.query('SELECT due_date::text AS due FROM tasks WHERE id=$1', [cId])).rows[0].due).toBe(addDays(today(), 4));
  });

  it('10: the changes text names 标为重要, 取消重要 and 归为复利 as appropriate', async () => {
    const title = `ops2 ${uid} 文案`;
    await insertTask(title, 0);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '文案', args: { items: [
        { task: refOf(req, title, 't'), action: 'set', value: 'compound' },
      ] } }], lookups: [] }),
    ]);
    expect(message.proposals[0].changes.join('\n')).toContain('归为复利');
    const important = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '文案', args: { items: [
        { task: refOf(req, title, 't'), action: 'set', important: true },
      ] } }], lookups: [] }),
    ]);
    expect(important.message.proposals[0].changes.join('\n')).toContain('标为重要');
  });
});
