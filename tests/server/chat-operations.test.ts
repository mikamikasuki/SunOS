import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { trainingItems } from '../../apps/server/src/routes/training.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Judgment-book and to-do operations proposed by the chat agent: record_belief, review_belief, update_tasks, and the
// beliefs / training / tasks lookups. The model is stubbed; each step is a reply, or a function of the request sent.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_ops' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const QUESTION = '帮我处理一下这件事';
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
/** Finds the ref the lookup text gave to a line that starts with this text, e.g. 「[b3] 某判断（」. */
function refOf(req: any, text: string, prefix: 'b' | 't'): string {
  const m = lastUser(req).match(new RegExp(`\\[(${prefix}\\d+)\\] ${esc(text)}（`));
  if (m) seenRefs.set(`${prefix}:${text}`, m[1]!);
  const ref = seenRefs.get(`${prefix}:${text}`);
  if (!ref) throw new Error(`no ${prefix} ref for ${text} in the lookup text`);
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

async function insertBelief(statement: string, conditions: string, recheckOn: string | null, status = 'active', probability: number | null = null): Promise<string> {
  const r = await t.db.query('INSERT INTO beliefs(statement,conditions,confidence,recheck_on,status,probability) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [statement, conditions, '中', recheckOn, status, probability]);
  return r.rows[0].id as string;
}

async function insertTask(title: string, dueInDays: number | null, status = 'todo'): Promise<string> {
  const r = await t.db.query('INSERT INTO tasks(title,status,due_date) VALUES ($1,$2,$3) RETURNING id', [title, status, dueInDays === null ? null : addDays(today(), dueInDays)]);
  return r.rows[0].id as string;
}

const recordStep = (args: Record<string, unknown>, title = '记进判断簿') => ({ reply: '好的，我记下这条判断。', proposals: [{ kind: 'record_belief', title, args }], lookups: [] });

describe('record_belief', () => {
  it('1: a judgment with a probability and conditions is offered as pending, and applying it writes one active belief', async () => {
    const statement = `判断一 ${uid}：一个月内接到第一个付费单`;
    const conditions = '到下个月底仍然没有付费订单，就说明判断错了';
    const { message } = await chat([recordStep({ statement, probability: 0.7, conditions })]);
    expect(message.proposals).toHaveLength(1);
    const p = message.proposals[0];
    expect(p.kind).toBe('record_belief');
    expect(p.status).toBe('pending');
    const changes = p.changes.join('\n');
    expect(changes).toContain(statement);
    expect(changes).toContain('70%');
    expect(changes).toContain(conditions);
    expect(changes).toContain(`复查日期：${addDays(today(), 30)}`);

    const res = await apply(message.id, 0);
    expect(res.status).toBe(200);
    const { rows } = await t.db.query('SELECT source, probability, confidence, status, recheck_on::text AS recheck_on FROM beliefs WHERE statement=$1', [statement]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'chat', status: 'active', confidence: '中', recheck_on: addDays(today(), 30) });
    expect(Number(rows[0].probability)).toBe(0.7);
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.href).toBe('/beliefs');
  });

  it('2: a percentage (85) is stored as 0.85 with confidence 高; 0.3 gives 低', async () => {
    const high = `判断二高 ${uid}`;
    const low = `判断二低 ${uid}`;
    const { message } = await chat([{ reply: '好', proposals: [
      { kind: 'record_belief', title: '高', args: { statement: high, probability: 85, conditions: '指标低于 X 就错' } },
      { kind: 'record_belief', title: '低', args: { statement: low, probability: 0.3, conditions: '指标高于 Y 就错' } },
    ], lookups: [] }]);
    expect(message.proposals).toHaveLength(2);
    expect((await apply(message.id, 0)).status).toBe(200);
    expect((await apply(message.id, 1)).status).toBe(200);
    const { rows } = await t.db.query('SELECT statement, probability, confidence FROM beliefs WHERE statement = ANY($1)', [[high, low]]);
    const byStatement = Object.fromEntries(rows.map((r: any) => [r.statement, r]));
    expect(Number(byStatement[high].probability)).toBe(0.85);
    expect(byStatement[high].confidence).toBe('高');
    expect(Number(byStatement[low].probability)).toBe(0.3);
    expect(byStatement[low].confidence).toBe('低');
  });

  it('3: missing or blank conditions are rejected: the proposal is repaired, then dropped with a 「无法执行」 note, and no row is written', async () => {
    const missing = `判断三无条件 ${uid}`;
    const blank = `判断三空白 ${uid}`;
    const { message } = await chat([{ reply: '好', proposals: [
      { kind: 'record_belief', title: '无条件', args: { statement: missing, probability: 0.6 } },
    ], lookups: [] }]);
    expect(kindsOf(message, 'record_belief')).toHaveLength(0);
    expect(message.content).toContain('无法执行');
    expect(message.content).toContain('需要 conditions');
    const blankReply = await chat([{ reply: '好', proposals: [
      { kind: 'record_belief', title: '空白条件', args: { statement: blank, probability: 0.6, conditions: '   ' } },
    ], lookups: [] }]);
    expect(kindsOf(blankReply.message, 'record_belief')).toHaveLength(0);
    const { rows } = await t.db.query('SELECT count(*)::int AS n FROM beliefs WHERE statement = ANY($1)', [[missing, blank]]);
    expect(rows[0].n).toBe(0);
  });

  it.each([0, 1, 1.5, 150])('4: probability %s is rejected, and no row is written', async (probability) => {
    const statement = `判断四 ${uid} p=${probability}`;
    const { message } = await chat([{ reply: '好', proposals: [{ kind: 'record_belief', title: '概率', args: { statement, probability, conditions: '到期数值低于 Z 就错' } }], lookups: [] }]);
    expect(kindsOf(message, 'record_belief')).toHaveLength(0);
    expect(message.content).toContain('无法执行');
    const { rows } = await t.db.query('SELECT count(*)::int AS n FROM beliefs WHERE statement=$1', [statement]);
    expect(rows[0].n).toBe(0);
  });

  it('5: recheckInDays 90 gives today+90; 0 and 5000 fall back to today+30', async () => {
    const cases: [unknown, number][] = [[90, 90], [0, 30], [5000, 30]];
    for (const [recheckInDays, days] of cases) {
      const statement = `判断五 ${uid} r=${String(recheckInDays)}`;
      const { message } = await chat([recordStep({ statement, probability: 0.5, conditions: '到期数值超过 W 就错', recheckInDays })]);
      expect(message.proposals[0].changes.join('\n')).toContain(`复查日期：${addDays(today(), days)}`);
      expect((await apply(message.id, 0)).status).toBe(200);
      const { rows } = await t.db.query('SELECT recheck_on::text AS recheck_on FROM beliefs WHERE statement=$1', [statement]);
      expect(rows[0].recheck_on).toBe(addDays(today(), days));
    }
  });
});

describe('review_belief', () => {
  it('6: after the beliefs lookup, refuted with an outcome is applied: the belief is refuted and has one review', async () => {
    const statement = `判断六 ${uid}：靠接单月入过三千`;
    const id = await insertBelief(statement, '连续两个月低于 3000 元', addDays(today(), 30));
    const outcome = '连续两个月收入低于 3000 元';
    const { message, seen } = await chat([
      lookup('beliefs'),
      (req) => ({ reply: '记下了。', proposals: [{ kind: 'review_belief', title: '复查判断', args: { belief: refOf(req, statement, 'b'), verdict: 'refuted', outcome } }], lookups: [] }),
    ]);
    expect(seen).toHaveLength(2);
    expect(message.proposals[0].kind).toBe('review_belief');
    expect(message.proposals[0].changes.join('\n')).toContain(statement);
    expect((await apply(message.id, 0)).status).toBe(200);
    const row = (await t.db.query('SELECT status, reviews FROM beliefs WHERE id=$1', [id])).rows[0];
    expect(row.status).toBe('refuted');
    expect(row.reviews).toHaveLength(1);
    expect(row.reviews[0]).toMatchObject({ verdict: 'refuted', outcome });
  });

  it('7: revised without revisedTo is rejected; with revisedTo the old row is revised and a new active row points back to it', async () => {
    const statement = `判断七 ${uid}：客户会按月续费`;
    const id = await insertBelief(statement, '续费率低于 30% 就改判', addDays(today(), 30));
    const bad = await chat([
      lookup('beliefs'),
      (req) => ({ reply: '好', proposals: [{ kind: 'review_belief', title: '修正', args: { belief: refOf(req, statement, 'b'), verdict: 'revised', outcome: '续费率 20%' } }], lookups: [] }),
    ]);
    expect(kindsOf(bad.message, 'review_belief')).toHaveLength(0);
    expect(bad.message.content).toContain('修正判断时需要 revisedTo');
    expect((await t.db.query('SELECT status FROM beliefs WHERE id=$1', [id])).rows[0].status).toBe('active');

    const revisedTo = `判断七修正 ${uid}：客户会按季度续费`;
    const good = await chat([
      lookup('beliefs'),
      (req) => ({ reply: '好', proposals: [{ kind: 'review_belief', title: '修正', args: { belief: refOf(req, statement, 'b'), verdict: 'revised', outcome: '续费率 20%', revisedTo } }], lookups: [] }),
    ]);
    expect((await apply(good.message.id, 0)).status).toBe(200);
    expect((await t.db.query('SELECT status FROM beliefs WHERE id=$1', [id])).rows[0].status).toBe('revised');
    const fresh = (await t.db.query('SELECT id, status, previous_id FROM beliefs WHERE statement=$1', [revisedTo])).rows;
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatchObject({ status: 'active', previous_id: id });
  });

  it('8: holds keeps the belief active and moves recheck_on to today+30', async () => {
    const statement = `判断八 ${uid}：目前还在做`;
    const id = await insertBelief(statement, '半年内没有进展就改判', addDays(today(), -1));
    const { message } = await chat([
      lookup('beliefs'),
      (req) => ({ reply: '好', proposals: [{ kind: 'review_belief', title: '仍成立', args: { belief: refOf(req, statement, 'b'), verdict: 'holds', outcome: '还在推进' } }], lookups: [] }),
    ]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const row = (await t.db.query("SELECT status, recheck_on::text AS recheck_on FROM beliefs WHERE id=$1", [id])).rows[0];
    expect(row.status).toBe('active');
    expect(row.recheck_on).toBe(addDays(today(), 30));
  });

  it('9: a ref the lookup never gave (b99) is rejected and nothing changes; a belief settled after proposing is refused on apply', async () => {
    const bogus = await chat([{ reply: '好', proposals: [{ kind: 'review_belief', title: '复查', args: { belief: 'b99', verdict: 'refuted', outcome: '发生了' } }], lookups: [] }]);
    expect(kindsOf(bogus.message, 'review_belief')).toHaveLength(0);
    expect(bogus.message.content).toContain('无法执行');

    const statement = `判断九 ${uid}：已经有结论的判断`;
    const id = await insertBelief(statement, '指标低于 Q 就错', addDays(today(), 30));
    const { message } = await chat([
      lookup('beliefs'),
      (req) => ({ reply: '好', proposals: [{ kind: 'review_belief', title: '复查', args: { belief: refOf(req, statement, 'b'), verdict: 'refuted', outcome: '发生了' } }], lookups: [] }),
    ]);
    await t.db.query("UPDATE beliefs SET status='confirmed' WHERE id=$1", [id]);
    const res = await apply(message.id, 0);
    expect(res.status).toBe(200);
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('failed');
    expect(saved.result.message).toContain('已经有结论');
  });

  it('10: the lookup marks a past-due judgment 已到期 and one without conditions 没有写改判条件', async () => {
    const overdue = `判断十 ${uid}：到期没复查、也没写条件`;
    const withConditions = `判断十乙 ${uid}：有条件、未到期`;
    await insertBelief(overdue, '', addDays(today(), -3));
    await insertBelief(withConditions, '指标跌破 R 就改判', addDays(today(), 20));
    const { seen } = await chat([lookup('beliefs'), { reply: '好', proposals: [], lookups: [] }]);
    const text = lastUser(seen[1]);
    expect(text).toMatch(new RegExp(`${esc(overdue)}（.*已到期`));
    expect(text).toContain('没有写改判条件');
    expect(text).toMatch(new RegExp(`${esc(withConditions)}（.*复查日期 ${addDays(today(), 20)}`));
    expect(text).not.toMatch(new RegExp(`${esc(withConditions)}（.*已到期`));
  });
});

describe('update_tasks', () => {
  it('11: done, reschedule (dueInDays 3) and drop are applied; the overdue to-do shows 「已逾期 10 天」 in the lookup', async () => {
    const doneTitle = `ops ${uid} 完成项`;
    const moveTitle = `ops ${uid} 改期项`;
    const dropTitle = `ops ${uid} 删除项`;
    const doneId = await insertTask(doneTitle, 0);
    const moveId = await insertTask(moveTitle, -10);
    const dropId = await insertTask(dropTitle, 0);
    const { message, seen } = await chat([
      lookup('tasks'),
      (req) => {
        expect(lastUser(req)).toContain('已逾期 10 天');
        return { reply: '好', proposals: [{ kind: 'update_tasks', title: '处理三个待办', args: { items: [
          { task: refOf(req, doneTitle, 't'), action: 'done' },
          { task: refOf(req, moveTitle, 't'), action: 'reschedule', dueInDays: 3 },
          { task: refOf(req, dropTitle, 't'), action: 'drop' },
        ] } }], lookups: [] };
      },
    ]);
    expect(seen).toHaveLength(2);
    expect(message.proposals[0].kind).toBe('update_tasks');
    const res = await apply(message.id, 0);
    expect(res.status).toBe(200);
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.message).toContain('3');
    const done = (await t.db.query('SELECT status, completed_at FROM tasks WHERE id=$1', [doneId])).rows[0];
    expect(done.status).toBe('done');
    expect(done.completed_at).not.toBeNull();
    expect((await t.db.query('SELECT due_date::text AS due FROM tasks WHERE id=$1', [moveId])).rows[0].due).toBe(addDays(today(), 3));
    expect((await t.db.query('SELECT count(*)::int AS n FROM tasks WHERE id=$1', [dropId])).rows[0].n).toBe(0);
  });

  it('12: the same task twice, reschedule without dueInDays, dueInDays -1 or 400, and an unknown action are all rejected; nothing changes', async () => {
    const title = `ops ${uid} 校验项`;
    const id = await insertTask(title, 0);
    const bad: any[][] = [
      [{ task: 'x', action: 'done' }, { task: 'x', action: 'reschedule', dueInDays: 2 }],
      [{ task: 'x', action: 'reschedule' }],
      [{ task: 'x', action: 'reschedule', dueInDays: -1 }],
      [{ task: 'x', action: 'reschedule', dueInDays: 400 }],
      [{ task: 'x', action: 'archive' }],
    ];
    for (const items of bad) {
      const { message } = await chat([
        lookup('tasks'),
        (req) => {
          const ref = refOf(req, title, 't');
          return { reply: '好', proposals: [{ kind: 'update_tasks', title: '改', args: { items: items.map((i) => ({ ...i, task: ref })) } }], lookups: [] };
        },
      ]);
      expect(kindsOf(message, 'update_tasks'), JSON.stringify(items)).toHaveLength(0);
      expect(message.content).toContain('无法执行');
    }
    expect((await t.db.query('SELECT status, due_date::text AS due FROM tasks WHERE id=$1', [id])).rows[0]).toEqual({ status: 'todo', due: addDays(today(), 0) });
  });

  it('12b: a to-do already done when the proposal is applied is not reported as changed', async () => {
    const title = `ops ${uid} 已完成项`;
    const id = await insertTask(title, 0);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '完成', args: { items: [{ task: refOf(req, title, 't'), action: 'done' }] } }], lookups: [] }),
    ]);
    await t.db.query("UPDATE tasks SET status='done', completed_at=now() WHERE id=$1", [id]);
    await apply(message.id, 0);
    const saved = (await getMessage(message.id)).proposals[0];
    expect(saved.status).toBe('failed');
  });

  it('13: a to-do deleted after proposing: the others still apply and the message names it; if all fail the proposal is failed', async () => {
    const aTitle = `ops ${uid} 甲`;
    const bTitle = `ops ${uid} 乙已删`;
    const cTitle = `ops ${uid} 丙`;
    await insertTask(aTitle, 0);
    const bId = await insertTask(bTitle, 0);
    const cId = await insertTask(cTitle, 0);
    const mixed = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '三项', args: { items: [
        { task: refOf(req, aTitle, 't'), action: 'done' },
        { task: refOf(req, bTitle, 't'), action: 'done' },
        { task: refOf(req, cTitle, 't'), action: 'reschedule', dueInDays: 5 },
      ] } }], lookups: [] }),
    ]);
    await t.db.query('DELETE FROM tasks WHERE id=$1', [bId]);
    await apply(mixed.message.id, 0);
    const savedMixed = (await getMessage(mixed.message.id)).proposals[0];
    expect(savedMixed.status).toBe('applied');
    expect(savedMixed.result.message).toContain(bTitle);
    expect((await t.db.query('SELECT due_date::text AS due FROM tasks WHERE id=$1', [cId])).rows[0].due).toBe(addDays(today(), 5));

  });

  it('13b: a drop of a to-do deleted after proposing is named as not changed', async () => {
    const dTitle = `ops ${uid} 丁`;
    const eTitle = `ops ${uid} 戊已删`;
    await insertTask(dTitle, 0);
    const eId = await insertTask(eTitle, 0);
    const drop = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '删除', args: { items: [
        { task: refOf(req, dTitle, 't'), action: 'done' },
        { task: refOf(req, eTitle, 't'), action: 'drop' },
      ] } }], lookups: [] }),
    ]);
    await t.db.query('DELETE FROM tasks WHERE id=$1', [eId]);
    await apply(drop.message.id, 0);
    const savedDrop = (await getMessage(drop.message.id)).proposals[0];
    expect(savedDrop.result.message).toContain(eTitle);
  });

  it('13c: when every to-do has gone, the proposal ends as failed', async () => {
    const allGoneTitle = `ops ${uid} 全部已删`;
    const goneId = await insertTask(allGoneTitle, 0);
    const all = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '完成', args: { items: [{ task: refOf(req, allGoneTitle, 't'), action: 'done' }] } }], lookups: [] }),
    ]);
    await t.db.query('DELETE FROM tasks WHERE id=$1', [goneId]);
    await apply(all.message.id, 0);
    const savedAll = (await getMessage(all.message.id)).proposals[0];
    expect(savedAll.status).toBe('failed');
  });

  it('14: applying the same update_tasks proposal twice completes and deletes nothing twice', async () => {
    const doneTitle = `ops ${uid} 重复完成`;
    const dropTitle = `ops ${uid} 重复删除`;
    const doneId = await insertTask(doneTitle, 0);
    const dropId = await insertTask(dropTitle, 0);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '处理', args: { items: [
        { task: refOf(req, doneTitle, 't'), action: 'done' },
        { task: refOf(req, dropTitle, 't'), action: 'drop' },
      ] } }], lookups: [] }),
    ]);
    const first = await apply(message.id, 0);
    expect(first.status).toBe(200);
    const completedAt = (await t.db.query('SELECT completed_at FROM tasks WHERE id=$1', [doneId])).rows[0].completed_at;
    const second = await apply(message.id, 0);
    expect([200, 409]).toContain(second.status);
    if (second.status === 409) expect(second.body.error?.code ?? second.body.code).toBe('ALREADY_HANDLED');
    expect((await getMessage(message.id)).proposals[0].status).toBe('applied');
    expect((await t.db.query('SELECT completed_at FROM tasks WHERE id=$1', [doneId])).rows[0].completed_at).toEqual(completedAt);
    expect((await t.db.query('SELECT count(*)::int AS n FROM tasks WHERE id=$1', [dropId])).rows[0].n).toBe(0);
  });
});

describe('training lookup', () => {
  it('15: the training lookup gives the six items with 已做 or 未做 for each', async () => {
    expect(trainingItems).toHaveLength(6);
    const { seen } = await chat([lookup('training'), { reply: '今天还差这些。', proposals: [], lookups: [] }]);
    const text = lastUser(seen[1]);
    for (const item of trainingItems) {
      expect(text).toMatch(new RegExp(`- \[[a-z]+\] (已做|未做)　${esc(item.label)}`));
    }
  });
});
