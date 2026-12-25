import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Journal operations proposed by the chat agent: write_journal (note and mood), and the lessons / inbox lookups.
// The model is stubbed; each step is a reply, or a function of the request sent.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_journal' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const QUESTION = '帮我处理一下这件事';
const uid = Math.random().toString(36).slice(2, 8);
const lookup = (type: string) => ({ reply: '', proposals: [], lookups: [{ type, ref: 'me' }] });

type Step = unknown | ((req: any) => unknown);

/** The text of the last user message the model was sent. */
function lastUser(req: any): string {
  const users = (req.messages as { role: string; content: string }[]).filter((m) => m.role === 'user');
  return users[users.length - 1]?.content ?? '';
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
const undo = (messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/undo`);
const getMessage = async (messageId: string) => (await t.call('GET', `/api/chat/messages/${messageId}`)).body;
const kindsOf = (message: any, kind: string) => (message.proposals ?? []).filter((p: any) => p.kind === kind);

/** Number of journal rows of a kind, optionally on one day. */
async function countEntries(kind: string, day?: string): Promise<number> {
  const r = day
    ? await t.db.query('SELECT count(*)::int AS n FROM journal_entries WHERE kind=$1 AND entry_date=$2', [kind, day])
    : await t.db.query('SELECT count(*)::int AS n FROM journal_entries WHERE kind=$1', [kind]);
  return r.rows[0].n as number;
}

const noteStep = (args: Record<string, unknown>, title = '写进日记') => ({ reply: '好的，我记进日记。', proposals: [{ kind: 'write_journal', title, args }], lookups: [] });
const moodStep = (args: Record<string, unknown>, title = '记录心情') => ({ reply: '好的，我记下心情。', proposals: [{ kind: 'write_journal', title, args }], lookups: [] });

describe('lookup lessons', () => {
  it('10a: with no reflections the lookup text says there are none yet', async () => {
    const { seen } = await chat([lookup('lessons'), { reply: '好', proposals: [], lookups: [] }]);
    expect(seen).toHaveLength(2);
    expect(lastUser(seen[1])).toContain('还没有');
  });

  it('10b: lists only reflections with a rule, newest first; rules without a lesson or without a rule are not listed', async () => {
    const older = `下次改计划前先看判断簿，就先写改判条件 ${uid}`;
    const newer = `下次一周内接三件事以上，就先停下来排优先级 ${uid}`;
    const noRuleOnly = `无规则复盘 ${uid}`;
    await t.db.query(`INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','复盘','',$2)`,
      [addDays(today(), -2), JSON.stringify({ lesson: { happened: '改了三次计划', gap: '没有先看判断', cause: '急', rule: older } })]);
    await t.db.query(`INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','复盘','',$2)`,
      [addDays(today(), -1), JSON.stringify({ lesson: { happened: '接了太多事', gap: '没排优先级', cause: '不好拒绝', rule: newer } })]);
    await t.db.query(`INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','复盘','',$2)`,
      [addDays(today(), -1), JSON.stringify({})]);
    await t.db.query(`INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','复盘','',$2)`,
      [addDays(today(), -1), JSON.stringify({ lesson: { happened: noRuleOnly, gap: 'x', cause: 'y' } })]);

    const { seen } = await chat([lookup('lessons'), { reply: '好', proposals: [], lookups: [] }]);
    const text = lastUser(seen[1]);
    const iNewer = text.indexOf(newer);
    const iOlder = text.indexOf(older);
    expect(iNewer).toBeGreaterThan(-1);
    expect(iOlder).toBeGreaterThan(-1);
    expect(iNewer).toBeLessThan(iOlder);
    expect(text).not.toContain(noRuleOnly);
    expect(text).not.toContain('还没有');
  });
});

describe('write_journal note', () => {
  it('1: a note with a body is offered as pending; applying it writes one note row for today with that body', async () => {
    const body = `今天和导师聊了开题 ${uid}`;
    const { message } = await chat([noteStep({ kind: 'note', body })]);
    expect(message.proposals).toHaveLength(1);
    const p = message.proposals[0];
    expect(p.kind).toBe('write_journal');
    expect(p.status).toBe('pending');
    expect(p.changes.join('\n')).toContain(body);

    const res = await apply(message.id, 0);
    expect(res.status).toBe(200);
    const { rows } = await t.db.query("SELECT id, kind, body, entry_date::text AS day FROM journal_entries WHERE body=$1", [body]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'note', body, day: today() });
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.href).toBe('/journal');
    expect(saved.result.created.table).toBe('journal_entries');
    expect(saved.result.created.ids).toContain(rows[0].id);
  });

  it('2: undo of the applied note deletes its row', async () => {
    const body = `撤销用的日记 ${uid}`;
    const { message } = await chat([noteStep({ kind: 'note', body })]);
    expect((await apply(message.id, 0)).status).toBe(200);
    expect((await t.db.query('SELECT count(*)::int AS n FROM journal_entries WHERE body=$1', [body])).rows[0].n).toBe(1);
    const res = await undo(message.id, 0);
    expect(res.status).toBe(200);
    expect((await t.db.query('SELECT count(*)::int AS n FROM journal_entries WHERE body=$1', [body])).rows[0].n).toBe(0);
    expect((await getMessage(message.id)).proposals[0].status).toBe('undone');
  });

  it('3: a note with a blank or missing body is rejected and no row is written', async () => {
    const before = await countEntries('note');
    const blank = await chat([noteStep({ kind: 'note', body: '   ' })]);
    expect(kindsOf(blank.message, 'write_journal')).toHaveLength(0);
    expect(blank.message.content).toContain('无法执行');
    const missing = await chat([noteStep({ kind: 'note' })]);
    expect(kindsOf(missing.message, 'write_journal')).toHaveLength(0);
    expect(missing.message.content).toContain('无法执行');
    expect(await countEntries('note')).toBe(before);
  });

  it('8a: date yesterday gives a row on that day', async () => {
    const yesterday = addDays(today(), -1);
    const body = `昨天的日记 ${uid}`;
    const { message } = await chat([noteStep({ kind: 'note', body, date: yesterday })]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const { rows } = await t.db.query('SELECT entry_date::text AS day FROM journal_entries WHERE body=$1', [body]);
    expect(rows).toHaveLength(1);
    expect(rows[0].day).toBe(yesterday);
  });

  it('8b: a future date is rejected; 2026-02-30 is rejected', async () => {
    const before = await countEntries('note');
    const future = `未来的日记 ${uid}`;
    const f = await chat([noteStep({ kind: 'note', body: future, date: addDays(today(), 1) })]);
    expect(kindsOf(f.message, 'write_journal')).toHaveLength(0);
    expect(f.message.content).toContain('无法执行');
    const invalid = await chat([noteStep({ kind: 'note', body: `假日期 ${uid}`, date: '2026-02-30' })]);
    expect(kindsOf(invalid.message, 'write_journal')).toHaveLength(0);
    expect(invalid.message.content).toContain('无法执行');
    expect(await countEntries('note')).toBe(before);
  });

  it.each([['empty string', ''], ['null', null]])('8c: date %s means today', async (_label, date) => {
    const body = `默认今天 ${uid} ${_label}`;
    const { message } = await chat([noteStep({ kind: 'note', body, date })]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const { rows } = await t.db.query('SELECT entry_date::text AS day FROM journal_entries WHERE body=$1', [body]);
    expect(rows).toHaveLength(1);
    expect(rows[0].day).toBe(today());
  });

  it('9: a body over 5000 characters is cut to 5000, and a title over 120 characters to 120', async () => {
    const body = 'a'.repeat(6000);
    const title = 'b'.repeat(130);
    const { message } = await chat([noteStep({ kind: 'note', body, title })]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const { rows } = await t.db.query("SELECT title, length(body) AS n, length(title) AS tn FROM journal_entries WHERE kind='note' AND body LIKE 'aaaa%' AND title LIKE 'bbbb%' ORDER BY created_at DESC LIMIT 1");
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].n)).toBe(5000);
    expect(Number(rows[0].tn)).toBe(120);
  });
});

describe('write_journal mood', () => {
  it('4: a mood 4 proposal applied writes one mood row with data.mood 4 and title 心情：不错', async () => {
    const { message } = await chat([moodStep({ kind: 'mood', mood: 4 })]);
    expect(message.proposals[0].kind).toBe('write_journal');
    expect((await apply(message.id, 0)).status).toBe(200);
    const { rows } = await t.db.query("SELECT title, data, entry_date::text AS day FROM journal_entries WHERE kind='mood' AND entry_date=$1", [today()]);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('心情：不错');
    expect(rows[0].data).toMatchObject({ mood: 4 });
  });

  it('5: a second mood for the same day replaces the first: still one row, mood 2, title 心情：不太好, other data keys kept', async () => {
    await t.db.query("UPDATE journal_entries SET data = data || '{\"sleepNote\":\"睡得少\"}'::jsonb WHERE kind='mood' AND entry_date=$1", [today()]);
    const { message } = await chat([moodStep({ kind: 'mood', mood: 2 })]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const { rows } = await t.db.query("SELECT title, data FROM journal_entries WHERE kind='mood' AND entry_date=$1", [today()]);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('心情：不太好');
    expect(rows[0].data).toMatchObject({ mood: 2, sleepNote: '睡得少' });
  });

  it.each([
    ['0', 0],
    ['6', 6],
    ['2.5', 2.5],
    ['"4" as a string', '4'],
    ['missing', undefined],
  ])('6: mood %s is rejected and no mood row is written', async (_label, mood) => {
    const day = addDays(today(), -5);
    const before = await countEntries('mood', day);
    const args: Record<string, unknown> = { kind: 'mood', date: day };
    if (mood !== undefined) args.mood = mood;
    const { message } = await chat([moodStep(args)]);
    expect(kindsOf(message, 'write_journal')).toHaveLength(0);
    expect(message.content).toContain('无法执行');
    expect(await countEntries('mood', day)).toBe(before);
  });

  it.each([['meal', 'meal'], ['reflection', 'reflection']])('7: kind %s is rejected', async (_label, kind) => {
    const before = await countEntries(kind);
    const { message } = await chat([noteStep({ kind, body: `不该写 ${uid}`, mood: 3 })]);
    expect(kindsOf(message, 'write_journal')).toHaveLength(0);
    expect(message.content).toContain('无法执行');
    expect(await countEntries(kind)).toBe(before);
  });
});

describe('lookup inbox', () => {
  it('11: the inbox lookup says how many are unread, lists each as 未读 or 已读, and collapses and cuts the body', async () => {
    const unreadTitle = `未读消息 ${uid}`;
    const readTitle = `已读消息 ${uid}`;
    const longBody = 'a \n\t b' + 'x'.repeat(300);
    await t.db.query("INSERT INTO inbox_items(title, body, source, read_at) VALUES ($1,$2,'system',NULL)", [unreadTitle, longBody]);
    await t.db.query("INSERT INTO inbox_items(title, body, source, read_at) VALUES ($1,$2,'system',now())", [readTitle, '已经看过']);

    const { seen } = await chat([lookup('inbox'), { reply: '好', proposals: [], lookups: [] }]);
    const text = lastUser(seen[1]);
    expect(text).toContain('未读 1 条');
    expect(text).toMatch(new RegExp(`未读　.*${unreadTitle}`));
    expect(text).toMatch(new RegExp(`已读　.*${readTitle}`));
    expect(text).toContain('a b' + 'x'.repeat(197));
    expect(text).not.toContain('x'.repeat(198));
    expect(text).not.toContain('\t');
  });
});
