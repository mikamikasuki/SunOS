import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { today } from '../../apps/server/src/http.js';
import { duplicateDateTasks } from '../../apps/server/src/chat/agent.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Editing pending record proposals before they are applied, and undoing applied ones within 24 hours.
// The model is a fake: ai.generate is stubbed. Every message is sent with execution 'review', so nothing auto-applies.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** Sends one message whose stubbed reply carries the given proposals; returns the saved assistant message. */
async function converse(proposals: any[], seen: any[] = [], content = '帮我记一下') {
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { seen.push(req); return answer({ reply: '好', proposals, lookups: [] }) as any; });
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content, execution: 'review' })).body;
  spy.mockRestore();
  return { convId: conv.id as string, message: sent.assistant as any };
}

const patch = (messageId: string, index: number, args: unknown) => t.call('PATCH', `/api/chat/messages/${messageId}/proposals/${index}`, { args });
const apply = (messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/apply`);
const undo = (messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/undo`);
const getMessage = async (messageId: string) => (await t.call('GET', `/api/chat/messages/${messageId}`)).body;

describe('editing a pending record proposal', () => {
  it('an edited amount and category are what gets written when the proposal is applied', async () => {
    const { message } = await converse([{ kind: 'log_money', title: '午饭', args: { direction: 'spend', amount: 35, category: '咖啡', title: '午饭' } }]);
    const edited = await patch(message.id, 0, { direction: 'spend', amount: 42, category: '餐饮', title: '午饭' });
    expect(edited.status).toBe(200);
    expect(edited.body.proposals[0].edited).toBe(true);
    expect(edited.body.proposals[0].changes.join('')).toContain('42');

    const applied = await apply(message.id, 0);
    expect(applied.status).toBe(200);
    expect(applied.body.proposals[0].status).toBe('applied');
    const rows = await t.db.query("SELECT data FROM journal_entries WHERE kind='money' AND title='午饭'");
    expect(rows.rows).toHaveLength(1);
    expect(Number(rows.rows[0].data.amount)).toBe(42);
    expect(rows.rows[0].data.category).toBe('餐饮');
  });

  it('an invalid edit is rejected and the proposal keeps its original amount and stays pending', async () => {
    const { message } = await converse([{ kind: 'log_money', title: '地铁', args: { direction: 'spend', amount: 35, category: '交通', title: '地铁' } }]);
    const bad = await patch(message.id, 0, { direction: 'spend', amount: -5, category: '交通', title: '地铁' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('PROPOSAL_INVALID');

    const saved = await getMessage(message.id);
    expect(saved.proposals[0].args.amount).toBe(35);
    expect(saved.proposals[0].status).toBe('pending');
    expect(saved.proposals[0].edited).toBeFalsy();
  });

  it('a kind that cannot be edited directly is rejected with PROPOSAL_NOT_EDITABLE', async () => {
    const { message } = await converse([{ kind: 'generate_brief', title: '日报', args: {} }]);
    const res = await patch(message.id, 0, {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('PROPOSAL_NOT_EDITABLE');
  });

  it('an edit after the proposal was applied is rejected with 409', async () => {
    const { message } = await converse([{ kind: 'log_money', title: '咖啡', args: { direction: 'spend', amount: 20, category: '咖啡', title: '咖啡' } }]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const res = await patch(message.id, 0, { direction: 'spend', amount: 99, category: '咖啡', title: '咖啡' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_HANDLED');
  });
});

describe('undoing an applied proposal', () => {
  it('add_tasks with two items: apply creates both tasks, undo removes them, a second undo changes nothing', async () => {
    const { message } = await converse([{ kind: 'add_tasks', title: '两件小事', args: { items: [{ title: '买牛奶', dueInDays: 1 }, { title: '还书' }] } }]);
    const applied = await apply(message.id, 0);
    expect(applied.status).toBe(200);
    const ids: string[] = applied.body.proposals[0].result.created.ids;
    expect(ids).toHaveLength(2);
    expect((await t.db.query('SELECT id FROM tasks WHERE id = ANY($1::uuid[])', [ids])).rows).toHaveLength(2);

    const first = await undo(message.id, 0);
    expect(first.status).toBe(200);
    expect(first.body.proposals[0].status).toBe('undone');
    expect(first.body.proposals[0].result.message.startsWith('已撤销')).toBe(true);
    expect((await t.db.query('SELECT id FROM tasks WHERE id = ANY($1::uuid[])', [ids])).rows).toHaveLength(0);

    const second = await undo(message.id, 0);
    expect(second.status).toBe(200);
    expect(second.body.proposals[0].status).toBe('undone');
    expect(second.body.proposals[0].result.message).toBe(first.body.proposals[0].result.message);
  });

  it('a workout undo deletes its journal row; undoing water (no created rows) is UNDO_UNAVAILABLE and the water total stays', async () => {
    const day = today();
    const { message } = await converse([
      { kind: 'log_health', title: '晨跑', args: { kind: 'workout', title: '晨跑', date: day, data: { activity: 'run', minutes: 30 } } },
      { kind: 'log_health', title: '喝水', args: { kind: 'water', title: '', date: day, data: { ml: 250 } } },
    ]);
    expect((await apply(message.id, 0)).status).toBe(200);
    const workoutIds: string[] = (await getMessage(message.id)).proposals[0].result.created.ids;
    expect((await t.db.query('SELECT id FROM journal_entries WHERE id = ANY($1::uuid[])', [workoutIds])).rows).toHaveLength(1);

    const undone = await undo(message.id, 0);
    expect(undone.status).toBe(200);
    expect(undone.body.proposals[0].status).toBe('undone');
    expect((await t.db.query('SELECT id FROM journal_entries WHERE id = ANY($1::uuid[])', [workoutIds])).rows).toHaveLength(0);

    expect((await apply(message.id, 1)).status).toBe(200);
    const water = await undo(message.id, 1);
    expect(water.status).toBe(400);
    expect(water.body.error.code).toBe('UNDO_UNAVAILABLE');
    const metric = await t.db.query("SELECT value FROM health_metrics WHERE metric='water_ml' AND day=$1", [day]);
    expect(metric.rows.length).toBeGreaterThan(0);
    expect(Number(metric.rows[0].value)).toBe(250);
  });

  it('a deadline date undo deletes the task it created', async () => {
    const { message } = await converse([{ kind: 'add_date', title: '交报名表', args: { kind: 'deadline', title: '交报名表', date: '2026-12-01' } }]);
    const applied = await apply(message.id, 0);
    expect(applied.status).toBe(200);
    const ids: string[] = applied.body.proposals[0].result.created.ids;
    expect((await t.db.query('SELECT id FROM tasks WHERE id = ANY($1::uuid[])', [ids])).rows).toHaveLength(1);

    const undone = await undo(message.id, 0);
    expect(undone.status).toBe(200);
    expect(undone.body.proposals[0].status).toBe('undone');
    expect((await t.db.query('SELECT id FROM tasks WHERE id = ANY($1::uuid[])', [ids])).rows).toHaveLength(0);
  });

  it('an undo after 24 hours is UNDO_EXPIRED and the created rows remain', async () => {
    const { message } = await converse([{ kind: 'add_tasks', title: '旧待办', args: { items: [{ title: '很久以前的事' }] } }]);
    const applied = await apply(message.id, 0);
    const ids: string[] = applied.body.proposals[0].result.created.ids;
    const longAgo = new Date(Date.now() - 25 * 3_600_000).toISOString();
    await t.db.query("UPDATE chat_messages SET proposals = jsonb_set(proposals, '{0,result,created,at}', to_jsonb($2::text)) WHERE id=$1", [message.id, longAgo]);

    const res = await undo(message.id, 0);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('UNDO_EXPIRED');
    expect((await t.db.query('SELECT id FROM tasks WHERE id = ANY($1::uuid[])', [ids])).rows).toHaveLength(1);
    expect((await getMessage(message.id)).proposals[0].status).toBe('applied');
  });

  it('when the user already deleted the task, undo succeeds and says so', async () => {
    const { message } = await converse([{ kind: 'add_date', title: '纪念', args: { kind: 'deadline', title: '纪念', date: '2026-12-02' } }]);
    const applied = await apply(message.id, 0);
    const taskId: string = applied.body.proposals[0].result.created.ids[0];
    expect((await t.call('DELETE', `/api/tasks/${taskId}`)).status).toBe(200);

    const res = await undo(message.id, 0);
    expect(res.status).toBe(200);
    expect(res.body.proposals[0].status).toBe('undone');
    expect(res.body.proposals[0].result.message).toContain('已被删除过');
  });

  it('the next reply sees an undone proposal as 执行后被用户撤销', async () => {
    const { convId, message } = await converse([{ kind: 'log_money', title: '书', args: { direction: 'spend', amount: 60, category: '书籍', title: '买书' } }]);
    expect((await apply(message.id, 0)).status).toBe(200);
    expect((await undo(message.id, 0)).status).toBe(200);

    const seen: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { seen.push(req); return answer({ reply: '好', proposals: [], lookups: [] }) as any; });
    await t.call('POST', `/api/chat/conversations/${convId}/messages`, { content: '那刚才那笔呢？', execution: 'review' });
    spy.mockRestore();

    expect(seen).toHaveLength(1);
    const history = JSON.stringify(seen[0].messages);
    expect(history).toContain('执行后被用户撤销');
  });
});

describe('duplicateDateTasks', () => {
  const dateP = (title: string) => ({ kind: 'add_date', args: { kind: 'deadline', title, date: '2026-12-01' } });
  const tasksP = (...titles: string[]) => ({ kind: 'add_tasks', args: { items: titles.map((title) => ({ title })) } });

  it('flags the same thing proposed as both a deadline and a task', () => {
    const problems = duplicateDateTasks([dateP('交周报'), tasksP('交周报')]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('交周报');
  });

  it('flags a reminder wording against the bare title', () => {
    expect(duplicateDateTasks([dateP('提醒我交周报'), tasksP('交周报')])).toHaveLength(1);
  });

  it('does not flag different things', () => {
    expect(duplicateDateTasks([dateP('交周报'), tasksP('预约体检')])).toEqual([]);
  });

  it('does not flag when only one kind is present', () => {
    expect(duplicateDateTasks([dateP('交周报')])).toEqual([]);
    expect(duplicateDateTasks([tasksP('交周报', '交周报')])).toEqual([]);
  });
});

describe('repair round for a duplicated deadline and task', () => {
  it('asks the model to fix it once, and saves only the corrected deadline', async () => {
    const day = new Date(`${today()}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() + 2);
    const dueDate = day.toISOString().slice(0, 10);
    const first = { reply: '好', proposals: [
      { kind: 'add_date', title: '交周报', args: { kind: 'deadline', title: '交周报', date: dueDate } },
      { kind: 'add_tasks', title: '添加待办', args: { items: [{ title: '交周报', dueInDays: 2 }] } },
    ], lookups: [] };
    const second = { reply: '好', proposals: [
      { kind: 'add_date', title: '交周报', args: { kind: 'deadline', title: '交周报', date: dueDate } },
    ], lookups: [] };
    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockResolvedValueOnce(answer(first) as any)
      .mockResolvedValueOnce(answer(second) as any);
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '提醒我两天后交周报', execution: 'review' })).body;
      expect(spy).toHaveBeenCalledTimes(2);
      const lastUser = [...(spy.mock.calls[1][0] as any).messages].reverse().find((m: any) => m.role === 'user');
      expect(String(lastUser.content)).toContain('同时提了截止日期');
      const proposals = sent.assistant.proposals;
      expect(proposals).toHaveLength(1);
      expect(proposals[0].kind).toBe('add_date');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('edited titles follow the new values', () => {
  it('after an amount edit the log_money title contains the new amount', async () => {
    const { message } = await converse([{ kind: 'log_money', title: '打车', args: { direction: 'spend', amount: 35, category: '交通', title: '打车' } }]);
    const res = await patch(message.id, 0, { direction: 'spend', amount: 42, category: '交通', title: '打车' });
    expect(res.status).toBe(200);
    expect(res.body.proposals[0].title).toContain('42');
  });

  it('after an items edit the add_tasks title is the new count', async () => {
    const { message } = await converse([{ kind: 'add_tasks', title: '几件事', args: { items: [{ title: 'a' }, { title: 'b' }] } }]);
    const res = await patch(message.id, 0, { items: [{ title: 'a' }, { title: 'b' }, { title: 'c' }] });
    expect(res.status).toBe(200);
    expect(res.body.proposals[0].title).toBe('添加 3 个待办');
  });
});

describe('previewing a create_workflow proposal', () => {
  const composed = {
    name: '每日待办整理', description: '', trigger: { type: 'manual' }, inputs: [],
    nodes: [
      { id: 'trigger', type: 'trigger', name: '开始', config: {} },
      { id: 'todo', type: 'data', name: '读取待办', config: { source: 'tasks_due' } },
      { id: 'send', type: 'inbox', name: '发到收件箱', config: { title: '待办', body: '{{todo.text}}' } },
    ],
    edges: [{ source: 'trigger', target: 'todo' }, { source: 'todo', target: 'send' }],
  };

  /** Chat turns return the proposal; the compose call returns the workflow. Only the chat turn is counted as a reply. */
  function stubModel() {
    return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.feature === 'workflows.compose') return answer(composed) as any;
      return answer({ reply: '好', proposals: [{ kind: 'create_workflow', title: '每日待办整理', args: { description: '每天早上读取待办发到收件箱' } }], lookups: [] }) as any;
    });
  }
  const composeCalls = (spy: { mock: { calls: any[][] } }) => spy.mock.calls.filter(([req]) => req?.feature === 'workflows.compose').length;

  async function createWorkflowMessage() {
    const spy = stubModel();
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '每天早上把待办发到收件箱', execution: 'review' })).body;
      return { message: sent.assistant as any, spy };
    } catch (err) {
      spy.mockRestore();
      throw err;
    }
  }

  const preview = (messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/preview`);
  const discard = (messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/discard`);

  it('preview stores the composed draft without saving a workflow and rewrites the changes', async () => {
    const { message, spy } = await createWorkflowMessage();
    try {
      const before = (await t.call('GET', '/api/workflows')).body.items.length;
      const res = await preview(message.id, 0);
      expect(res.status).toBe(200);
      const proposal = res.body.proposals[0];
      expect(proposal.args.draft.name).toBe('每日待办整理');
      expect(Array.isArray(proposal.args.notes)).toBe(true);
      expect(proposal.changes).toEqual(expect.arrayContaining(['流程「每日待办整理」', '运行：手动', expect.stringMatching(/^1\. 读取待办（.+）$/), expect.stringMatching(/^2\. 发到收件箱（.+）$/)]));
      expect(composeCalls(spy)).toBe(1);
      expect((await t.call('GET', '/api/workflows')).body.items.length).toBe(before);
    } finally {
      spy.mockRestore();
    }
  });

  it('a second preview returns the same message without generating again', async () => {
    const { message, spy } = await createWorkflowMessage();
    try {
      const first = await preview(message.id, 0);
      expect(first.status).toBe(200);
      expect(composeCalls(spy)).toBe(1);
      const second = await preview(message.id, 0);
      expect(second.status).toBe(200);
      expect(composeCalls(spy)).toBe(1);
      expect(second.body.proposals[0].args.draft).toEqual(first.body.proposals[0].args.draft);
    } finally {
      spy.mockRestore();
    }
  });

  it('applying a previewed proposal uses the draft, does not generate again, and creates the workflow', async () => {
    const { message, spy } = await createWorkflowMessage();
    try {
      expect((await preview(message.id, 0)).status).toBe(200);
      expect(composeCalls(spy)).toBe(1);
      const applied = await apply(message.id, 0);
      expect(applied.status).toBe(200);
      expect(applied.body.proposals[0].status).toBe('applied');
      expect(composeCalls(spy)).toBe(1);

      const href: string = applied.body.proposals[0].result.href;
      const id = href.split('/').pop()!;
      const list = (await t.call('GET', '/api/workflows')).body.items as any[];
      const created = list.find((w) => w.id === id);
      expect(created).toBeTruthy();
      expect(created.name).toBe('每日待办整理');
      expect(created.graph.nodes).toHaveLength(3);
    } finally {
      spy.mockRestore();
    }
  });

  it('preview on a non-workflow proposal is PREVIEW_UNAVAILABLE', async () => {
    const { message } = await converse([{ kind: 'log_money', title: '书', args: { direction: 'spend', amount: 60, category: '书籍', title: '买书' } }]);
    const res = await preview(message.id, 0);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('PREVIEW_UNAVAILABLE');
  });

  it('preview after the proposal was discarded is 409', async () => {
    const { message, spy } = await createWorkflowMessage();
    try {
      expect((await discard(message.id, 0)).status).toBe(200);
      const res = await preview(message.id, 0);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ALREADY_HANDLED');
      expect(composeCalls(spy)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});
