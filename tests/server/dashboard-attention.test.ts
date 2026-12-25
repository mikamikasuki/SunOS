import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// The `attention` list of GET /api/dashboard: waiting runs, failed map generations, pending chat proposals and
// recheck tasks. No model calls; rows are inserted directly.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_dashboard_attention' }); }, 120_000);
afterAll(async () => { await t?.close(); });

// Each test starts from an empty database so counts do not leak between tests.
afterEach(async () => {
  await t.db.query('DELETE FROM chat_messages');
  await t.db.query('DELETE FROM conversations');
  await t.db.query('DELETE FROM workflow_runs');
  await t.db.query('DELETE FROM workflows');
  await t.db.query('DELETE FROM maps');
  await t.db.query('DELETE FROM tasks');
});

async function attention() {
  const res = await t.call('GET', '/api/dashboard');
  expect(res.status).toBe(200);
  return res.body.attention as any[];
}

async function insertWorkflow(name: string) {
  const r = await t.db.query("INSERT INTO workflows(name) VALUES ($1) RETURNING id", [name]);
  return r.rows[0].id as string;
}

async function insertRun(workflowId: string, status: string) {
  const r = await t.db.query("INSERT INTO workflow_runs(workflow_id, status, graph) VALUES ($1,$2,'{\"nodes\":[],\"edges\":[]}'::jsonb) RETURNING id", [workflowId, status]);
  return r.rows[0].id as string;
}

async function insertMap(title: string, meta: Record<string, unknown>, archived = false) {
  const r = await t.db.query("INSERT INTO maps(kind, title, meta, archived) VALUES ('mind', $1, $2::jsonb, $3) RETURNING id", [title, JSON.stringify(meta), archived]);
  return r.rows[0].id as string;
}

async function insertConversation(title: string) {
  const r = await t.db.query('INSERT INTO conversations(title) VALUES ($1) RETURNING id', [title]);
  return r.rows[0].id as string;
}

async function insertMessage(conversationId: string, role: 'user' | 'assistant', proposals: unknown, ageDays = 0) {
  const r = await t.db.query(
    "INSERT INTO chat_messages(conversation_id, role, content, proposals, created_at) VALUES ($1,$2,'',$3::jsonb, now() - ($4 || ' days')::interval) RETURNING id",
    [conversationId, role, JSON.stringify(proposals), String(ageDays)],
  );
  return r.rows[0].id as string;
}

async function insertTask(title: string, dueDate: string | null, status: 'todo' | 'done' = 'todo') {
  const r = await t.db.query(
    "INSERT INTO tasks(title, due_date, status, completed_at) VALUES ($1, $2::date, $3, CASE WHEN $3 = 'done' THEN now() ELSE NULL END) RETURNING id",
    [title, dueDate, status],
  );
  return r.rows[0].id as string;
}

describe('dashboard attention list', () => {
  it('is an empty array on a fresh app', async () => {
    expect(await attention()).toEqual([]);
  });

  it('lists a waiting run with the workflow name in the title and a link to the run', async () => {
    const wid = await insertWorkflow('周报整理');
    const rid = await insertRun(wid, 'waiting');
    const items = await attention();
    const runs = items.filter((i) => i.kind === 'run');
    expect(runs).toHaveLength(1);
    expect(runs[0].title).toContain('周报整理');
    expect(runs[0].title).toBe('「周报整理」在等你回答');
    expect(runs[0].href).toBe(`/workflows/${wid}?run=${rid}`);
    expect(typeof runs[0].detail).toBe('string');
  });

  it('does not list runs that are not waiting', async () => {
    const wid = await insertWorkflow('已完成流程');
    await insertRun(wid, 'succeeded');
    expect((await attention()).filter((i) => i.kind === 'run')).toEqual([]);
  });

  it('lists a map whose generation failed, and not archived, done, or plain maps', async () => {
    const failedId = await insertMap('失败的地图', { generation: { status: 'failed' } });
    await insertMap('已归档的失败地图', { generation: { status: 'failed' } }, true);
    await insertMap('生成完成的地图', { generation: { status: 'done' } });
    await insertMap('普通地图', {});
    const maps = (await attention()).filter((i) => i.kind === 'map');
    expect(maps).toHaveLength(1);
    expect(maps[0].title).toBe('「失败的地图」没有生成完');
    expect(maps[0].href).toBe(`/maps/${failedId}`);
  });

  it('counts pending proposals per conversation and ignores old and malformed ones', async () => {
    const cid = await insertConversation('规划讨论');
    await insertMessage(cid, 'assistant', [
      { kind: 'add_task', status: 'pending' },
      { kind: 'add_task', status: 'pending' },
      { kind: 'add_task', status: 'applied' },
    ]);
    // Old message with pending proposals: not counted.
    const oldCid = await insertConversation('很久以前的对话');
    await insertMessage(oldCid, 'assistant', [{ kind: 'add_task', status: 'pending' }], 10);
    // Malformed proposals (object, not array): must not break the endpoint.
    const badCid = await insertConversation('格式错误的对话');
    await insertMessage(badCid, 'assistant', {});

    const res = await t.call('GET', '/api/dashboard');
    expect(res.status).toBe(200);
    const proposals = res.body.attention.filter((i: any) => i.kind === 'proposal');
    expect(proposals).toHaveLength(1);
    expect(proposals[0].title).toContain('2 个');
    expect(proposals[0].title).toBe('2 个操作提议还没处理');
    expect(proposals[0].detail).toBe('来自对话「规划讨论」');
    expect(proposals[0].href).toBe(`/chat?id=${cid}`);
  });

  it('lists a recheck due today with the due-today detail', async () => {
    await insertTask('复查：面试率是否高于5%', today());
    const items = (await attention()).filter((i) => i.kind === 'recheck');
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('复查：面试率是否高于5%');
    expect(items[0].detail.startsWith('今天该复查了')).toBe(true);
    expect(items[0].href).toBe('/tasks');
  });

  it('lists a recheck due in 3 days, and not one due in 10 days', async () => {
    await insertTask('复查：三天后的复查', addDays(today(), 3));
    await insertTask('复查：十天后的复查', addDays(today(), 10));
    const items = (await attention()).filter((i) => i.kind === 'recheck');
    const titles = items.map((i) => i.title);
    expect(titles).toContain('复查：三天后的复查');
    expect(titles).not.toContain('复查：十天后的复查');
    const three = items.find((i) => i.title === '复查：三天后的复查');
    expect(three.detail.startsWith('今天该复查了')).toBe(false);
    expect(three.detail).toContain(addDays(today(), 3));
  });

  it('does not list a normal task due today, or a done recheck', async () => {
    await insertTask('普通待办今天到期', today());
    await insertTask('复查：已经完成的复查', today(), 'done');
    expect((await attention()).filter((i) => i.kind === 'recheck')).toEqual([]);
  });

  it('keeps the existing dashboard keys alongside attention', async () => {
    const res = await t.call('GET', '/api/dashboard');
    expect(res.status).toBe(200);
    for (const key of ['date', 'name', 'profileNameInvalid', 'tasks', 'completed', 'maps', 'reviews', 'inbox', 'journal', 'workflows', 'attention']) {
      expect(res.body).toHaveProperty(key);
    }
    expect(Array.isArray(res.body.attention)).toBe(true);
  });
});
