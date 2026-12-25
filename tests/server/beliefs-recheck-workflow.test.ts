import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// The 'beliefs_due' source of the data node and the 'beliefs-recheck' template, run on isolated databases.
// Beliefs are created through POST /api/beliefs and reviewed through POST /api/beliefs/:id/review. No model is called.

const pos = { x: 0, y: 0 };

async function makeBelief(t: TestApp, body: Record<string, unknown>) {
  const res = await t.call('POST', '/api/beliefs', { statement: '默认判断', ...body });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function runTemplate(t: TestApp, templateId = 'beliefs-recheck') {
  const wf = await t.call('POST', '/api/workflows', { templateId });
  expect(wf.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input: {} });
  expect(started.status).toBe(200);
  const run = await waitForRun(t, started.body.runId);
  return { workflowId: wf.body.id as string, run };
}

async function inboxFor(t: TestApp, workflowId: string) {
  const res = await t.call('GET', '/api/inbox');
  expect(res.status).toBe(200);
  return (res.body.items as any[]).filter((i) => i.workflowId === workflowId);
}

async function runDataSource(t: TestApp) {
  const N = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, name: id, position: pos, config });
  const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });
  const wf = await t.call('POST', '/api/workflows', { name: 'beliefs_due probe', graph: { nodes: [N('trigger', 'trigger'), N('due', 'data', { source: 'beliefs_due' })], edges: [E('trigger', 'due')] } });
  expect(wf.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input: {} });
  expect(started.status).toBe(200);
  const run = await waitForRun(t, started.body.runId);
  expect(run.status).toBe('succeeded');
  return run.steps.find((s: any) => s.nodeId === 'due')?.output as { items: any[]; text: string; count: number };
}

describe('data node source beliefs_due', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_beliefs_due' }); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('lists active judgments due within 7 days, ordered by recheck date, with statement, confidence and conditions', async () => {
    const now = today();
    await makeBelief(t, { statement: '今天复查的判断', recheckOn: now, confidence: '高', conditions: '合同签不下来' });
    await makeBelief(t, { statement: '三天后复查的判断', recheckOn: addDays(now, 3), confidence: '中' });
    await makeBelief(t, { statement: '七天后复查的判断', recheckOn: addDays(now, 7), confidence: '低' });
    await makeBelief(t, { statement: '已经过期的判断', recheckOn: addDays(now, -2), confidence: '中', conditions: '数据没更新' });
    await makeBelief(t, { statement: '八天后复查的判断', recheckOn: addDays(now, 8), confidence: '中' });
    await makeBelief(t, { statement: '没有复查日期的判断', recheckOn: null, confidence: '中' });
    const settled = await makeBelief(t, { statement: '已经结案的判断', recheckOn: addDays(now, 1), confidence: '高' });
    const review = await t.call('POST', `/api/beliefs/${settled.id}/review`, { verdict: 'confirmed', outcome: '现实证实了' });
    expect(review.status).toBe(200);

    const out = await runDataSource(t);
    const statements = out.items.map((i: any) => i.statement);
    expect(statements).toEqual(['已经过期的判断', '今天复查的判断', '三天后复查的判断', '七天后复查的判断']);
    expect(out.count).toBe(4);

    expect(out.text).toContain('今天复查的判断');
    expect(out.text).toContain('可信度高');
    expect(out.text).toContain('合同签不下来');
    expect(out.text).toContain('已经过期的判断');
    expect(out.text).toContain('已到期');
    expect(out.text).toContain('数据没更新');
    expect(out.text).toContain('七天后复查的判断');
    expect(out.text).not.toContain('八天后复查的判断');
    expect(out.text).not.toContain('没有复查日期的判断');
    expect(out.text).not.toContain('已经结案的判断');
    // Ordered by recheckOn: the overdue one comes first, then today, +3, +7.
    expect(out.text.indexOf('已经过期的判断')).toBeLessThan(out.text.indexOf('今天复查的判断'));
    expect(out.text.indexOf('今天复查的判断')).toBeLessThan(out.text.indexOf('三天后复查的判断'));
    expect(out.text.indexOf('三天后复查的判断')).toBeLessThan(out.text.indexOf('七天后复查的判断'));
  });
});

describe('beliefs-recheck template run', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_recheck_due' }); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('creates one inbox item with both statements when two judgments are due', async () => {
    const now = today();
    await makeBelief(t, { statement: '第一条要复查的判断', recheckOn: now, confidence: '高' });
    await makeBelief(t, { statement: '第二条要复查的判断', recheckOn: addDays(now, 5), confidence: '中', conditions: '利率不变' });

    const { workflowId, run } = await runTemplate(t);
    expect(run.status).toBe('succeeded');

    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('这周要复查 2 条判断');
    expect(items[0].body).toContain('第一条要复查的判断');
    expect(items[0].body).toContain('第二条要复查的判断');
  });

  it('creates no inbox item when nothing is due', async () => {
    const t2 = await setupTestApp({ prefix: 'sunos_test_recheck_none' });
    try {
      await makeBelief(t2, { statement: '八天后才复查', recheckOn: addDays(today(), 8), confidence: '中' });
      await makeBelief(t2, { statement: '没有复查日期', recheckOn: null, confidence: '中' });

      const { workflowId, run } = await runTemplate(t2);
      expect(run.status).toBe('succeeded');
      expect(await inboxFor(t2, workflowId)).toHaveLength(0);
    } finally {
      await t2.close();
    }
  });
});

describe('beliefs-recheck template catalog entry', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_recheck_catalog' }); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('is listed with category 规划 and a weekly schedule trigger', async () => {
    const res = await t.call('GET', '/api/workflows/catalog');
    expect(res.status).toBe(200);
    const template = (res.body.templates as any[]).find((x) => x.id === 'beliefs-recheck');
    expect(template).toBeDefined();
    expect(template.category).toBe('规划');
    expect(template.trigger.type).toBe('schedule');
    expect(typeof template.trigger.cron).toBe('string');
    expect(template.trigger.cron).toBe('0 20 * * 0');
  });
});
