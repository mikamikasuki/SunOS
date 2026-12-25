import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Inbox operations proposed by the chat agent: handle_inbox marks messages read, or turns one into a to-do.
// The lookup gives each message a ref like [i1]. The model is stubbed; each step is a reply, or a function of the request.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_inbox' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const QUESTION = '收件箱里的消息帮我处理一下';
const uid = Math.random().toString(36).slice(2, 8);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lookup = (type: string) => ({ reply: '', proposals: [], lookups: [{ type, ref: 'me' }] });

type Step = unknown | ((req: any) => unknown);

/** The text of the last user message the model was sent. */
function lastUser(req: any): string {
  const users = (req.messages as { role: string; content: string }[]).filter((m) => m.role === 'user');
  return users[users.length - 1]?.content ?? '';
}

// A ref is only visible in the lookup turn. Remember it, so a repair turn (which no longer carries the lookup text) can reuse it.
const seenRefs = new Map<string, string>();
/** Finds the ref the inbox lookup gave to the message with this title, e.g. 「[i3] 未读　…　标题：」. */
function refOf(req: any, title: string): string {
  const m = lastUser(req).match(new RegExp(`\\[(i\\d+)\\] (?:未读|已读)[^\\n]*?${esc(title)}：`));
  if (m) seenRefs.set(`i:${title}`, m[1]!);
  const ref = seenRefs.get(`i:${title}`);
  if (!ref) throw new Error(`no i ref for ${title} in the lookup text`);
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
const proposalStep = (items: (ref: string) => unknown[], title = '处理收件箱') => (req: any) => ({ reply: '好', proposals: [{ kind: 'handle_inbox', title, args: { items: items(refOf(req, currentTitle)) } }], lookups: [] });
let currentTitle = '';

async function insertInbox(title: string, body = '这是一条测试消息。'): Promise<string> {
  const r = await t.db.query("INSERT INTO inbox_items(title, body, source) VALUES ($1, $2, 'system') RETURNING id", [title, body]);
  return r.rows[0].id as string;
}

async function readAt(id: string): Promise<string | null> {
  return (await t.db.query('SELECT read_at FROM inbox_items WHERE id=$1', [id])).rows[0]?.read_at ?? null;
}

async function countTasks(title: string): Promise<number> {
  return (await t.db.query('SELECT count(*)::int AS n FROM tasks WHERE title=$1', [title])).rows[0].n;
}

describe('handle_inbox lookup', () => {
  it('1: the inbox lookup gives each message a [i…] ref with 未读 or 已读 and the unread count', async () => {
    const title = `ops ${uid} 房东消息`;
    await insertInbox(title);
    const unreadCount = (await t.db.query('SELECT count(*)::int AS n FROM (SELECT read_at FROM inbox_items ORDER BY (read_at IS NULL) DESC, created_at DESC LIMIT 20) s WHERE read_at IS NULL')).rows[0].n as number;
    const { seen } = await chat([
      lookup('inbox'),
      (req) => {
        const text = lastUser(req);
        expect(text).toMatch(/\[i\d+\] 未读/);
        expect(text).toContain(`未读 ${unreadCount} 条`);
        expect(text).toContain(title);
        return { reply: '看到了', proposals: [], lookups: [] };
      },
    ]);
    expect(seen).toHaveLength(2);
  });
});

describe('handle_inbox apply', () => {
  it('2: action read on an unread message sets read_at; the proposal is applied and the message says 1 条', async () => {
    const title = `ops ${uid} 读消息`;
    const id = await insertInbox(title);
    currentTitle = title;
    const { message } = await chat([lookup('inbox'), proposalStep((ref) => [{ item: ref, action: 'read' }])]);
    expect(kindsOf(message, 'handle_inbox')).toHaveLength(1);
    expect(await readAt(id)).toBeNull();
    const res = await apply(message.id, 0);
    expect(res.status).toBe(200);
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.message).toContain('1 条');
    expect(await readAt(id)).not.toBeNull();
  });

  it('3: action task with 「给房东回电话确认维修时间」 and dueInDays 2 creates a to-do due today+2, marks the message read, and points to /tasks', async () => {
    const title = `ops ${uid} 维修消息`;
    const todo = '给房东回电话确认维修时间';
    const id = await insertInbox(title);
    currentTitle = title;
    const { message } = await chat([lookup('inbox'), proposalStep((ref) => [{ item: ref, action: 'task', task: todo, dueInDays: 2 }])]);
    const res = await apply(message.id, 0);
    expect(res.status).toBe(200);
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.message).toContain('新建 1 个待办');
    expect(saved.result.href).toBe('/tasks');
    const task = (await t.db.query("SELECT due_date::text AS due FROM tasks WHERE title=$1", [todo])).rows;
    expect(task).toHaveLength(1);
    expect(task[0].due).toBe(addDays(today(), 2));
    expect(await readAt(id)).not.toBeNull();
  });

  it('4: task without task text, blank task, unknown action, constructor action, the same message twice, and an unseen ref (i99) are all rejected; nothing is created', async () => {
    const cases: { label: string; items: (ref: string, title: string) => unknown[] }[] = [
      { label: 'task without text', items: (ref) => [{ item: ref, action: 'task', dueInDays: 1 }] },
      { label: 'blank task', items: (ref, title) => [{ item: ref, action: 'task', task: '   ' }] },
      { label: 'unknown action', items: (ref) => [{ item: ref, action: 'archive' }] },
      { label: 'constructor action', items: (ref) => [{ item: ref, action: 'constructor' }] },
      { label: 'same message twice', items: (ref) => [{ item: ref, action: 'read' }, { item: ref, action: 'read' }] },
      { label: 'ref never shown', items: () => [{ item: 'i99', action: 'read' }] },
    ];
    for (const c of cases) {
      const title = `ops ${uid} 校验 ${c.label}`;
      const id = await insertInbox(title);
      currentTitle = title;
      const todo = `ops ${uid} 不应创建的待办`;
      const { message } = await chat([lookup('inbox'), (req) => ({ reply: '好', proposals: [{ kind: 'handle_inbox', title: '处理', args: { items: c.items(refOf(req, title), title).map((x: any) => (x.task ? { ...x, task: x.task.trim() ? todo : x.task } : x)) } }], lookups: [] })]);
      expect(kindsOf(message, 'handle_inbox'), c.label).toHaveLength(0);
      expect(message.content, c.label).toContain('无法执行');
      expect(await readAt(id), c.label).toBeNull();
      expect(await countTasks(todo), c.label).toBe(0);
    }
  });

  it('5: a message deleted after proposing: the others still apply and the failed one is named; if all fail the proposal is failed', async () => {
    const aTitle = `ops ${uid} 甲消息`;
    const bTitle = `ops ${uid} 乙消息已删`;
    const cTitle = `ops ${uid} 丙消息`;
    const aId = await insertInbox(aTitle);
    const bId = await insertInbox(bTitle);
    const cId = await insertInbox(cTitle);
    const mixedRefs: Record<string, string> = {};
    const mixed = await chat([
      lookup('inbox'),
      (req) => {
        mixedRefs[aTitle] = refOf(req, aTitle); mixedRefs[bTitle] = refOf(req, bTitle); mixedRefs[cTitle] = refOf(req, cTitle);
        return { reply: '好', proposals: [{ kind: 'handle_inbox', title: '三条', args: { items: [
          { item: mixedRefs[aTitle], action: 'read' },
          { item: mixedRefs[bTitle], action: 'read' },
          { item: mixedRefs[cTitle], action: 'read' },
        ] } }], lookups: [] };
      },
    ]);
    await t.db.query('DELETE FROM inbox_items WHERE id=$1', [bId]);
    await apply(mixed.message.id, 0);
    const savedMixed = (await getMessage(mixed.message.id)).proposals[0];
    expect(savedMixed.status).toBe('applied');
    expect(savedMixed.result.message).toContain(bTitle);
    expect(await readAt(aId)).not.toBeNull();
    expect(await readAt(cId)).not.toBeNull();

    const dTitle = `ops ${uid} 丁消息已删`;
    const dId = await insertInbox(dTitle);
    const all = await chat([
      lookup('inbox'),
      (req) => ({ reply: '好', proposals: [{ kind: 'handle_inbox', title: '一条', args: { items: [{ item: refOf(req, dTitle), action: 'read' }] } }], lookups: [] }),
    ]);
    await t.db.query('DELETE FROM inbox_items WHERE id=$1', [dId]);
    await apply(all.message.id, 0);
    expect((await getMessage(all.message.id)).proposals[0].status).toBe('failed');
  });

  it('5b: a task action on a message deleted after proposing creates no to-do', async () => {
    const title = `ops ${uid} 戊消息已删`;
    const todo = `ops ${uid} 戊的待办`;
    const id = await insertInbox(title);
    currentTitle = title;
    const { message } = await chat([lookup('inbox'), proposalStep((ref) => [{ item: ref, action: 'task', task: todo }])]);
    await t.db.query('DELETE FROM inbox_items WHERE id=$1', [id]);
    await apply(message.id, 0);
    expect((await getMessage(message.id)).proposals[0].status).toBe('failed');
    expect(await countTasks(todo)).toBe(0);
  });

  it('6: applying the same task proposal twice does not create a second to-do', async () => {
    const title = `ops ${uid} 重复消息`;
    const todo = `ops ${uid} 重复的待办`;
    await insertInbox(title);
    currentTitle = title;
    const { message } = await chat([lookup('inbox'), proposalStep((ref) => [{ item: ref, action: 'task', task: todo, dueInDays: 1 }])]);
    const first = await apply(message.id, 0);
    expect(first.status).toBe(200);
    const second = await apply(message.id, 0);
    expect([200, 409]).toContain(second.status);
    expect(await countTasks(todo)).toBe(1);
    expect((await getMessage(message.id)).proposals[0].status).toBe('applied');
  });
});
