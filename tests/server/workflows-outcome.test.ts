import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, name: id, position: pos, config });
const minimalGraph = () => ({ nodes: [N('trigger', 'trigger')], edges: [] });

async function createWorkflow(name: string) {
  const res = await t.call('POST', '/api/workflows', { name, graph: minimalGraph() });
  expect(res.status).toBe(200);
  return res.body as { id: string };
}

interface StepSpec { type: string; status?: 'succeeded' | 'failed' | 'skipped'; output?: unknown }

/** Inserts a run directly. `ago` is a Postgres interval such as '1 hour'. */
async function insertRun(workflowId: string, opts: { status: string; ago: string; steps?: StepSpec[]; usage?: Record<string, unknown> }) {
  const usage = opts.usage ?? { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const res = await t.db.query(
    `INSERT INTO workflow_runs(workflow_id, status, graph, usage, created_at, started_at, finished_at)
     VALUES ($1, $2, '{}'::jsonb, $3, now() - $4::interval, now() - $4::interval, now() - $4::interval) RETURNING id`,
    [workflowId, opts.status, JSON.stringify(usage), opts.ago],
  );
  const runId: string = res.rows[0].id;
  let i = 0;
  for (const step of opts.steps ?? []) {
    i += 1;
    await t.db.query(
      `INSERT INTO workflow_steps(run_id, node_id, node_type, status, output, started_at, finished_at)
       VALUES ($1, $2, $3, $4, $5, now() - $6::interval, now() - $6::interval)`,
      [runId, `${step.type}-${i}`, step.type, step.status ?? 'succeeded', JSON.stringify(step.output ?? null), opts.ago],
    );
  }
  return runId;
}

async function listItems(): Promise<any[]> {
  const res = await t.call('GET', '/api/workflows');
  expect(res.status).toBe(200);
  return res.body.items;
}

async function itemFor(id: string) {
  const item = (await listItems()).find((w) => w.id === id);
  expect(item, `workflow ${id} present in list`).toBeDefined();
  return item;
}

describe('GET /api/workflows outcome and cost fields', () => {
  it('1. a workflow with no runs has lastOutcome null and cost30d null', async () => {
    const wf = await createWorkflow('no runs yet');
    const item = await itemFor(wf.id);
    expect(item.lastOutcome).toBeNull();
    expect(item.cost30d).toBeNull();
  });

  it('2. lastOutcome summarises the latest succeeded run action steps in fixed order', async () => {
    const wf = await createWorkflow('outcome summary');
    await insertRun(wf.id, {
      status: 'succeeded',
      ago: '1 hour',
      steps: [
        { type: 'tasks', output: { count: 3 } },
        { type: 'tasks', output: { count: 2 } },
        { type: 'inbox', output: { ok: true } },
        { type: 'journal', output: { ok: true } },
      ],
    });
    const item = await itemFor(wf.id);
    expect(item.lastOutcome).toBe('添加 5 条待办 · 发到收件箱 · 写入日记');
  });

  it('3. failed tasks steps and newer failed runs do not feed lastOutcome', async () => {
    const wf = await createWorkflow('failures ignored');
    // Older succeeded run: one tasks step failed (count 9 must not count), one inbox step succeeded.
    await insertRun(wf.id, {
      status: 'succeeded',
      ago: '2 hours',
      steps: [
        { type: 'tasks', status: 'failed', output: { count: 9 } },
        { type: 'inbox', output: { ok: true } },
      ],
    });
    // Newer run that failed overall, with succeeded steps that must be ignored.
    await insertRun(wf.id, {
      status: 'failed',
      ago: '1 hour',
      steps: [
        { type: 'tasks', output: { count: 4 } },
        { type: 'journal', output: { ok: true } },
      ],
    });
    const item = await itemFor(wf.id);
    expect(item.lastOutcome).toBe('发到收件箱');
  });

  it('4. cost30d sums recent costUsd, excludes runs older than 30 days, skips runs without costUsd', async () => {
    const wf = await createWorkflow('cost sum');
    await insertRun(wf.id, { status: 'succeeded', ago: '1 day', usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.01 } });
    await insertRun(wf.id, { status: 'failed', ago: '2 days', usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.02 } });
    await insertRun(wf.id, { status: 'succeeded', ago: '40 days', usage: { inputTokens: 10, outputTokens: 5, costUsd: 5 } });
    await insertRun(wf.id, { status: 'succeeded', ago: '3 days', usage: { inputTokens: 10, outputTokens: 5 } });
    const item = await itemFor(wf.id);
    expect(item.cost30d).toBe(0.03);
  });

  it('5. two workflows each get their own outcome and cost without mixing', async () => {
    const a = await createWorkflow('workflow A');
    const b = await createWorkflow('workflow B');
    await insertRun(a.id, {
      status: 'succeeded',
      ago: '1 hour',
      steps: [{ type: 'webhook', output: { ok: true } }],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.5 },
    });
    await insertRun(b.id, {
      status: 'succeeded',
      ago: '1 hour',
      steps: [{ type: 'map_nodes', output: { ok: true } }, { type: 'tasks', output: { count: 1 } }],
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.25 },
    });
    const itemA = await itemFor(a.id);
    const itemB = await itemFor(b.id);
    expect(itemA.lastOutcome).toBe('通知外部服务');
    expect(itemB.lastOutcome).toBe('添加 1 条待办 · 更新地图');
    expect(itemA.cost30d).toBe(0.5);
    expect(itemB.cost30d).toBe(0.25);
  });

  it('6. existing fields lastStatus and runCount are still present', async () => {
    const wf = await createWorkflow('existing fields');
    await insertRun(wf.id, { status: 'succeeded', ago: '2 hours' });
    await insertRun(wf.id, { status: 'failed', ago: '1 hour' });
    const item = await itemFor(wf.id);
    expect(item).toHaveProperty('lastStatus', 'failed');
    expect(item).toHaveProperty('runCount', 2);
    expect(item).toHaveProperty('lastOutcome');
    expect(item).toHaveProperty('cost30d');
  });
});
