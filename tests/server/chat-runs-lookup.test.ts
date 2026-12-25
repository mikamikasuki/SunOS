import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// The chat assistant's `runs` lookup: the person's non-scout flows, whether they are on, their next run, failures in
// the last 30 days, and the last three runs of each flow. The model is stubbed: a lookup turn, then an answer turn.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_runs' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
beforeEach(async () => { await t.db.query('DELETE FROM workflows'); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const QUESTION = '我的流程最近跑得怎么样？';
const lookup = (type: string) => ({ reply: '', proposals: [], lookups: [{ type, ref: 'me' }] });
const lastUser = (req: any): string => {
  const users = (req.messages as { role: string; content: string }[]).filter((m) => m.role === 'user');
  return users[users.length - 1]?.content ?? '';
};

type Step = unknown | ((req: any) => unknown);

/** Sends one message with the model stubbed. Steps are used in order; the last one repeats. Returns every request seen. */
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

/** The runs lookup text the model received on its second call. */
async function runsText(): Promise<string> {
  const { seen } = await chat([lookup('runs'), { reply: '好的。', proposals: [], lookups: [] }]);
  expect(seen.length).toBeGreaterThanOrEqual(2);
  return lastUser(seen[1]);
}

async function insertFlow(name: string, opts: { enabled?: boolean; nextRunAt?: string | null; role?: 'automation' | 'scout' } = {}): Promise<string> {
  const r = await t.db.query(
    `INSERT INTO workflows(name, enabled, next_run_at, role, graph, trigger) VALUES ($1,$2,$3,$4,'{"nodes":[],"edges":[]}','{"type":"manual"}') RETURNING id`,
    [name, opts.enabled ?? false, opts.nextRunAt ?? null, opts.role ?? 'automation'],
  );
  return r.rows[0].id as string;
}

/** Inserts a run `daysAgo` days back. For a failure, pass the failed step's id and error. */
async function insertRun(workflowId: string, opts: { status?: string; daysAgo?: number; minutesAgo?: number; output?: unknown; failedStep?: string; error?: string } = {}): Promise<string> {
  const r = await t.db.query(
    `INSERT INTO workflow_runs(workflow_id, status, output, error, graph, created_at, finished_at)
     VALUES ($1,$2,$3,$4,'{"nodes":[],"edges":[]}', now() - ($5::int * interval '1 day') - ($6::int * interval '1 minute'), now()) RETURNING id`,
    [workflowId, opts.status ?? 'succeeded', opts.output === undefined ? null : JSON.stringify(opts.output), opts.status === 'failed' ? (opts.error ?? null) : null, opts.daysAgo ?? 0, opts.minutesAgo ?? 0],
  );
  const runId = r.rows[0].id as string;
  if (opts.failedStep) {
    await t.db.query(
      `INSERT INTO workflow_steps(run_id, node_id, node_type, status, error) VALUES ($1,$2,'model','failed',$3)`,
      [runId, opts.failedStep, opts.error ?? null],
    );
  }
  return runId;
}

describe('runs lookup', () => {
  it('1: with no flows the lookup says 还没有流程', async () => {
    const text = await runsText();
    expect(text).toContain('还没有流程');
  });

  it('2: an enabled flow with a next run and a succeeded run shows its name, state, next run, result and a ref', async () => {
    const id = await insertFlow('每周复利摘要', { enabled: true, nextRunAt: '2026-11-23T09:00:00Z' });
    await insertRun(id, { status: 'succeeded', output: { text: '本周复利 3 件' }, daysAgo: 1 });
    const text = await runsText();
    expect(text).toContain('每周复利摘要');
    expect(text).toContain('已启用');
    expect(text).toContain('下次');
    expect(text).toMatch(/下次 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(text).toContain('成功');
    expect(text).toContain('本周复利 3 件');
    expect(text).toMatch(/\(w\d+\) 每周复利摘要/);
  });

  it('3: a failed run shows the failed step and its error, and the 30-day failure count', async () => {
    const id = await insertFlow('晨间简报', { enabled: true });
    await insertRun(id, { status: 'failed', failedStep: 'research', error: '模型服务不可用', daysAgo: 2 });
    const text = await runsText();
    expect(text).toContain('失败');
    expect(text).toContain('步骤「research」');
    expect(text).toContain('模型服务不可用');
    expect(text).toContain('30 天内失败 1 次');
  });

  it('4: a disabled flow says 未启用; a flow with no runs in 30 days says 最近 30 天没有运行; a run older than 30 days is not listed', async () => {
    await insertFlow('停用的流程', { enabled: false });
    const idOld = await insertFlow('只有旧运行的流程', { enabled: true });
    await insertRun(idOld, { status: 'succeeded', output: { text: 'OLD-RUN-MARKER' }, daysAgo: 40 });
    const text = await runsText();
    expect(text).toContain('停用的流程');
    expect(text).toContain('未启用');
    expect(text).toContain('只有旧运行的流程');
    expect(text).toContain('最近 30 天没有运行');
    expect(text).not.toContain('OLD-RUN-MARKER');
  });

  it('5: at most three runs per flow, newest first; output longer than 160 characters is cut', async () => {
    const id = await insertFlow('多次运行的流程', { enabled: true });
    for (let n = 1; n <= 5; n++) {
      await insertRun(id, { status: 'succeeded', output: { text: `RUN-${n}` }, daysAgo: n });
    }
    const long = await insertFlow('输出很长的流程', { enabled: true });
    await insertRun(long, { status: 'succeeded', output: { text: 'x'.repeat(300) }, daysAgo: 0 });
    const text = await runsText();
    const from = text.indexOf('多次运行的流程');
    const next = text.indexOf('\n- (', from + 1);
    const block = text.slice(from, next === -1 ? undefined : next);
    expect(block).toContain('RUN-1');
    expect(block).toContain('RUN-2');
    expect(block).toContain('RUN-3');
    expect(block).not.toContain('RUN-4');
    expect(block).not.toContain('RUN-5');
    expect(block.indexOf('RUN-1')).toBeLessThan(block.indexOf('RUN-2'));
    expect(block.indexOf('RUN-2')).toBeLessThan(block.indexOf('RUN-3'));
    expect(text).not.toContain('x'.repeat(200));
    expect(text).toContain('x'.repeat(20));
  });

  it('6: scout flows are not listed', async () => {
    await insertFlow('斥候流程-不应出现', { enabled: true, role: 'scout' });
    await insertFlow('普通流程', { enabled: true });
    const text = await runsText();
    expect(text).not.toContain('斥候流程-不应出现');
    expect(text).toContain('普通流程');
  });

  it('7: a run_workflow proposal with the lookup ref resolves to that flow id', async () => {
    const id = await insertFlow('可以重跑的流程', { enabled: true });
    await insertRun(id, { status: 'failed', failedStep: 'research', error: '模型服务不可用', daysAgo: 1 });
    const seen: any[] = [];
    let i = 0;
    const steps: Step[] = [
      lookup('runs'),
      (req: any) => {
        seen.push(req);
        const ref = lastUser(req).match(/\((w\d+)\) 可以重跑的流程/)?.[1];
        if (!ref) throw new Error('no ref for 可以重跑的流程 in the lookup text');
        return { reply: '我可以帮你重跑一次。', proposals: [{ kind: 'run_workflow', title: '重跑「可以重跑的流程」', args: { workflow: ref } }], lookups: [] };
      },
    ];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const step = steps[Math.min(i++, steps.length - 1)];
      return answer(typeof step === 'function' ? (step as any)(req) : step) as any;
    });
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '那个失败的流程能重跑吗？', execution: 'review' });
      expect(sent.status).toBe(200);
      const proposal = (sent.body.assistant.proposals ?? []).find((p: any) => p.kind === 'run_workflow');
      expect(proposal).toBeDefined();
      const stored = (await t.call('GET', `/api/chat/messages/${sent.body.assistant.id}`)).body;
      const storedProposal = (stored.proposals ?? []).find((p: any) => p.kind === 'run_workflow');
      expect(storedProposal.args.id).toBe(id);
    } finally {
      spy.mockRestore();
    }
  });
});
