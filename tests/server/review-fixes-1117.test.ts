import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Regression checks for the 2026-11-17 review fixes: update_tasks / review_belief enum validation (agent.ts), the per-flow
// runs lookup (agent.ts), experiments GET cut-off, capacity and target bounds (routes/training.ts), and the mood append in
// write_journal (routes/chat.ts). Same helpers and stubbed-model pattern as chat-operations, chat-runs-lookup,
// health-experiments and chat-journal-ops.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_review_1117' }); }, 120_000);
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

// A ref is only visible in the lookup turn. Remember it, so the answer turn can reuse it.
const seenRefs = new Map<string, string>();
function refOf(req: any, text: string, prefix: 'b' | 't' | 'w'): string {
  const m = lastUser(req).match(new RegExp(`\\[?\\(?(${prefix}\\d+)\\)?\\]? ${esc(text)}`));
  if (m) seenRefs.set(`${prefix}:${text}`, m[1]!);
  const ref = seenRefs.get(`${prefix}:${text}`);
  if (!ref) throw new Error(`no ${prefix} ref for ${text} in the lookup text`);
  return ref;
}

/** Sends one message with the model stubbed. Steps are used in order; the last one repeats. */
async function chat(steps: Step[], question = QUESTION) {
  const seen: any[] = [];
  let i = 0;
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    seen.push(req);
    const step = steps[Math.min(i++, steps.length - 1)];
    return answer(typeof step === 'function' ? step(req) : step) as any;
  });
  try {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: question, execution: 'review' });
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

async function insertBelief(statement: string, conditions: string, recheckOn: string | null): Promise<string> {
  const r = await t.db.query("INSERT INTO beliefs(statement,conditions,confidence,recheck_on,status) VALUES ($1,$2,'中',$3,'active') RETURNING id", [statement, conditions, recheckOn]);
  return r.rows[0].id as string;
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. update_tasks and review_belief enum validation (Object.hasOwn)
// ---------------------------------------------------------------------------------------------------------------------
describe('update_tasks action and value validation', () => {
  it.each(['constructor', 'toString', '__proto__'])('action "%s" is rejected and no to-do changes', async (action) => {
    const title = `review ${uid} 动作 ${action}`;
    const id = await insertTask(title, 0);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '改', args: { items: [{ task: refOf(req, title, 't'), action }] } }], lookups: [] }),
    ]);
    expect(kindsOf(message, 'update_tasks'), action).toHaveLength(0);
    expect(message.content).toContain('无法执行');
    const row = (await t.db.query('SELECT status, due_date::text AS due, priority FROM tasks WHERE id=$1', [id])).rows[0];
    expect(row.status).toBe('todo');
    expect(row.due).toBe(addDays(today(), 0));
    expect(row.priority).toBe(0);
  });

  it('action "set" with value "constructor" and no valid important is rejected and nothing changes', async () => {
    const title = `review ${uid} 值 constructor`;
    const id = await insertTask(title, 0);
    const { message } = await chat([
      lookup('tasks'),
      (req) => ({ reply: '好', proposals: [{ kind: 'update_tasks', title: '改', args: { items: [{ task: refOf(req, title, 't'), action: 'set', value: 'constructor' }] } }], lookups: [] }),
    ]);
    expect(kindsOf(message, 'update_tasks')).toHaveLength(0);
    expect(message.content).toContain('无法执行');
    const row = (await t.db.query('SELECT status, priority, kind FROM tasks WHERE id=$1', [id])).rows[0];
    expect(row.status).toBe('todo');
    expect(row.priority).toBe(0);
    expect(row.kind).toBe('todo');
  });
});

describe('review_belief verdict validation', () => {
  it('verdict "toString" is rejected before any apply, and the belief keeps its status and reviews', async () => {
    const statement = `review ${uid} 判断 verdict toString`;
    const id = await insertBelief(statement, '指标低于 K 就错', addDays(today(), 30));
    const { message } = await chat([
      lookup('beliefs'),
      (req) => ({ reply: '好', proposals: [{ kind: 'review_belief', title: '复查', args: { belief: refOf(req, statement, 'b'), verdict: 'toString', outcome: '发生了' } }], lookups: [] }),
    ]);
    expect(kindsOf(message, 'review_belief')).toHaveLength(0);
    expect(message.content).toContain('无法执行');
    const row = (await t.db.query('SELECT status, reviews FROM beliefs WHERE id=$1', [id])).rows[0];
    expect(row.status).toBe('active');
    expect(row.reviews).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. runs lookup: per-flow last three runs and per-flow 30-day failure count
// ---------------------------------------------------------------------------------------------------------------------
describe('runs lookup per-flow limits', () => {
  beforeEach(async () => { await t.db.query('DELETE FROM workflows'); });

  async function insertFlow(name: string): Promise<string> {
    const r = await t.db.query(
      `INSERT INTO workflows(name, enabled, next_run_at, role, graph, trigger) VALUES ($1,true,NULL,'automation','{"nodes":[],"edges":[]}','{"type":"manual"}') RETURNING id`,
      [name],
    );
    return r.rows[0].id as string;
  }

  /** Inserts a run; `daysAgo` and `minutesAgo` place it in time. Failed runs carry a failed step and error. */
  async function insertRun(workflowId: string, opts: { status: string; daysAgo: number; minutesAgo: number; output?: unknown; failedStep?: string; error?: string }): Promise<void> {
    const r = await t.db.query(
      `INSERT INTO workflow_runs(workflow_id, status, output, error, graph, created_at, finished_at)
       VALUES ($1,$2,$3,$4,'{"nodes":[],"edges":[]}', now() - ($5::int * interval '1 day') - ($6::int * interval '1 minute'), now()) RETURNING id`,
      [workflowId, opts.status, opts.output === undefined ? null : JSON.stringify(opts.output), opts.status === 'failed' ? (opts.error ?? null) : null, opts.daysAgo, opts.minutesAgo],
    );
    if (opts.failedStep) {
      await t.db.query(`INSERT INTO workflow_steps(run_id, node_id, node_type, status, error) VALUES ($1,$2,'model','failed',$3)`, [r.rows[0].id, opts.failedStep, opts.error ?? null]);
    }
  }

  it('flow A (62 runs in 30 days) lists at most 3 runs; flow B (5 failures 20 days ago) says 30 天内失败 5 次 and lists its runs', async () => {
    const nameA = `review${uid}甲流程`;
    const nameB = `review${uid}乙流程`;
    const a = await insertFlow(nameA);
    const b = await insertFlow(nameB);
    for (let n = 1; n <= 62; n++) await insertRun(a, { status: 'succeeded', output: { text: `甲-RUN-${n}` }, daysAgo: 1, minutesAgo: n });
    for (let n = 1; n <= 5; n++) await insertRun(b, { status: 'failed', failedStep: 'research', error: `乙-ERR-${n} 模型超时`, daysAgo: 20, minutesAgo: n });

    const { seen } = await chat([lookup('runs'), { reply: '好的。', proposals: [], lookups: [] }]);
    const text = lastUser(seen[1]);
    const from = (name: string) => text.indexOf(name);
    const blockOf = (name: string) => {
      const start = from(name);
      expect(start, `${name} is in the lookup`).toBeGreaterThanOrEqual(0);
      const next = text.indexOf('\n- (', start + 1);
      return text.slice(start, next === -1 ? undefined : next);
    };

    const blockB = blockOf(nameB);
    expect(blockB).toContain('30 天内失败 5 次');
    expect(blockB).toContain('失败');
    expect(blockB).toContain('步骤「research」');
    expect(blockB).toContain('乙-ERR-1');

    const blockA = blockOf(nameA);
    const listed = blockA.match(/甲-RUN-\d+/g) ?? [];
    expect(listed.length).toBeGreaterThanOrEqual(1);
    expect(listed.length).toBeLessThanOrEqual(3);
    expect(blockA).not.toContain('30 天内失败');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. experiments: GET reads up to yesterday; POST capacity; target bounds
// ---------------------------------------------------------------------------------------------------------------------
describe('experiments review fixes', () => {
  const writeItems = (items: unknown[]) =>
    t.db.query('INSERT INTO settings(key,value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', ['health_experiments', JSON.stringify({ items })]);
  const storedItems = async (): Promise<any[]> => (await t.db.query("SELECT value FROM settings WHERE key='health_experiments'")).rows[0]?.value?.items ?? [];
  const endsYesterday = (start: string, days: number) => addDays(start, days - 1) < today();

  it('an experiment ending yesterday with lag 1: an extreme mood recorded today does not change `during`', async () => {
    const start = addDays(today(), -7);
    await writeItems([{ id: randomUUID(), x: 'sleep', y: 'mood', lag: 1, target: 7, start, days: 7, createdAt: '2026-01-01T00:00:00.000Z' }]);
    // Baseline: 28 days before start, mood alternating 2 and 3.
    for (let i = 1; i <= 28; i++) {
      await t.db.query("INSERT INTO journal_entries(entry_date, kind, data) VALUES ($1, 'mood', $2::jsonb)", [addDays(start, -i), JSON.stringify({ mood: i % 2 ? 2 : 3 })]);
    }
    // Window: sleep 8 on all seven days; mood 5 on the days after each sleep day up to yesterday.
    for (let i = 0; i < 7; i++) {
      await t.db.query("INSERT INTO journal_entries(entry_date, kind, data) VALUES ($1, 'sleep', $2::jsonb)", [addDays(start, i), JSON.stringify({ hours: 8 })]);
      if (addDays(start, i + 1) < today()) {
        await t.db.query("INSERT INTO journal_entries(entry_date, kind, data) VALUES ($1, 'mood', $2::jsonb)", [addDays(start, i + 1), JSON.stringify({ mood: 5 })]);
      }
    }
    const before = (await t.call('GET', '/api/health/experiments')).body.items[0].result;
    expect(before.during).not.toBeNull();

    await t.db.query("INSERT INTO journal_entries(entry_date, kind, data) VALUES ($1, 'mood', $2::jsonb)", [today(), JSON.stringify({ mood: 1 })]);
    const after = (await t.call('GET', '/api/health/experiments')).body.items[0].result;
    expect(after.during).toBe(before.during);
    expect(after.kept).toBe(before.kept);
    expect(after.state).toBe(before.state);
  });

  it('10 running experiments: an 11th POST gets 409 TOO_MANY_EXPERIMENTS', async () => {
    const metrics = ['sleep', 'steps', 'mood', 'done'] as const;
    const pairs = metrics.flatMap((x) => metrics.filter((y) => y !== x).map((y) => [x, y] as const));
    const running = pairs.slice(0, 10).map(([x, y], i) => ({
      id: randomUUID(), x, y, lag: 0, target: x === 'sleep' ? 7 : 1, start: today(), days: 7, createdAt: `2026-11-1${i % 10}T00:00:00.000Z`,
    }));
    await writeItems(running);
    const [x, y] = pairs[10]!;
    const res = await t.call('POST', '/api/health/experiments', { x, y, target: x === 'sleep' ? 7 : 1, days: 7 });
    expect(res.status).toBe(409);
    expect(res.raw).toContain('TOO_MANY_EXPERIMENTS');
    expect((await storedItems()).map((e) => e.id).sort()).toEqual(running.map((e) => e.id).sort());
  });

  it('9 running and 3 finished stored: a new POST keeps all 9 running plus the new one, and drops the finished ones', async () => {
    const metrics = ['sleep', 'steps', 'mood', 'done'] as const;
    const pairs = metrics.flatMap((x) => metrics.filter((y) => y !== x).map((y) => [x, y] as const));
    const running = pairs.slice(0, 9).map(([x, y]) => ({ id: randomUUID(), x, y, lag: 0, target: x === 'sleep' ? 7 : 1, start: today(), days: 7, createdAt: '2026-11-01T00:00:00.000Z' }));
    const finished = [0, 1, 2].map((i) => ({ id: randomUUID(), x: 'done', y: 'mood', lag: 0, target: 1, start: addDays(today(), -30 - i), days: 5, createdAt: '2026-10-01T00:00:00.000Z' }));
    await writeItems([...running, ...finished]);
    const [x, y] = pairs[9]!;
    const res = await t.call('POST', '/api/health/experiments', { x, y, target: x === 'sleep' ? 7 : 1, days: 7 });
    expect(res.status).toBe(200);

    const stored = await storedItems();
    expect(stored).toHaveLength(10);
    const ids = stored.map((e) => e.id);
    for (const e of running) expect(ids).toContain(e.id);
    expect(ids).toContain(res.body.id);
    for (const e of finished) expect(ids).not.toContain(e.id);
    expect(stored.every((e) => endsYesterday(e.start, e.days) === false)).toBe(true);
  });

  it('a mood target of 6 is refused with 400', async () => {
    const res = await t.call('POST', '/api/health/experiments', { x: 'mood', y: 'sleep', target: 6, days: 7 });
    expect(res.status).toBe(400);
  });

  it('a done target of 31 is refused with 400', async () => {
    const res = await t.call('POST', '/api/health/experiments', { x: 'done', y: 'mood', target: 31, days: 7 });
    expect(res.status).toBe(400);
  });

  it.each([3, 12])('a sleep target of %s is refused with 400 (existing rule)', async (target) => {
    const res = await t.call('POST', '/api/health/experiments', { x: 'sleep', y: 'mood', target, days: 7 });
    expect(res.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. write_journal mood: a second proposal for the same day appends its body
// ---------------------------------------------------------------------------------------------------------------------
describe('write_journal mood append', () => {
  it('an existing mood entry with body 「早上有点累」 gets 「下午好多了」 appended, and its mood becomes the new value', async () => {
    const day = addDays(today(), -(300 + Math.floor(Math.random() * 300)));
    const existing = await t.db.query(
      "INSERT INTO journal_entries(entry_date, kind, title, body, data) VALUES ($1,'mood','心情：不太好','早上有点累','{\"mood\":2}'::jsonb) RETURNING id",
      [day],
    );
    const existingId = existing.rows[0].id as string;

    const { message } = await chat([{ reply: '好的，我记下心情。', proposals: [{ kind: 'write_journal', title: '记录心情', args: { kind: 'mood', mood: 4, body: '下午好多了', date: day } }], lookups: [] }]);
    expect(kindsOf(message, 'write_journal')).toHaveLength(1);
    const res = await apply(message.id, 0);
    expect(res.status).toBe(200);

    const rows = (await t.db.query("SELECT id, body, data FROM journal_entries WHERE entry_date=$1 AND kind='mood'", [day])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(existingId);
    expect(rows[0].body).toBe('早上有点累\n下午好多了');
    expect(rows[0].data.mood).toBe(4);
    expect((await getMessage(message.id)).proposals[0].status).toBe('applied');
  });
});
