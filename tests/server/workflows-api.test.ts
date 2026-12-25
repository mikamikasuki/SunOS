import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });

/** A tiny local HTTP server so http-node behaviour can be scripted without leaving loopback. */
async function startServer(handler: (req: IncomingMessage, res: ServerResponse, n: number) => void) {
  let hits = 0;
  const server = http.createServer((req, res) => handler(req, res, ++hits));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    hits: () => hits,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

async function createWorkflow(body: Record<string, unknown>) {
  const res = await t.call('POST', '/api/workflows', body);
  expect(res.status).toBe(200);
  return res.body as { id: string };
}

const branchingGraph = () => ({
  nodes: [
    N('trigger', 'trigger', {}, { name: '开始' }),
    N('tasks', 'data', { source: 'tasks_due' }),
    N('calc', 'code', { code: 'return { value: nodes.tasks.count };' }),
    N('check', 'condition', { left: '{{calc.value}}', operator: 'gt', right: '0' }),
    N('yes', 'inbox', { title: '待办 {{tasks.count}} 项', body: '{{tasks.text}}' }),
    N('no', 'inbox', { title: '没有待办', body: '无' }),
  ],
  edges: [E('trigger', 'tasks'), E('tasks', 'calc'), E('calc', 'check'), E('check', 'yes', 'true'), E('check', 'no', 'false')],
});

describe('catalog and templates', () => {
  // 每月结构扫描 and 判断簿复查提醒 added 2026-11-14, so there are ten core templates.
  it('catalog lists node types, the twenty-three core, six explore and nine investment templates', async () => {
    const res = await t.call('GET', '/api/workflows/catalog');
    expect(res.status).toBe(200);
    const types = res.body.nodes.map((n: any) => n.type);
    expect(types).toEqual(expect.arrayContaining(['trigger', 'llm', 'data', 'http', 'rss', 'condition', 'code', 'inbox', 'journal', 'tasks', 'map_nodes', 'webhook']));
    expect(types).toEqual(expect.arrayContaining(['invest_asset', 'invest_compare', 'invest_portfolio', 'invest_options', 'invest_screen', 'invest_analyst', 'invest_report', 'invest_thesis_check']));
    expect(types).toEqual(expect.arrayContaining(['calc', 'compare', 'extract', 'cite', 'timeline']));
    // 10 → 14 on 2026-11-16: body-signal-alert, beliefs-evidence, rules-review and decision-two-paths were added.
    expect(res.body.templates.filter((t: any) => t.category !== '投资' && t.category !== '探索')).toHaveLength(23);
    expect(res.body.templates.map((t: any) => t.id)).toEqual(expect.arrayContaining(['body-signal-alert', 'beliefs-evidence', 'rules-review', 'decision-two-paths', 'compound-weekly', 'money-monthly', 'stale-maps-monthly', 'life-milestones', 'asymmetric-radar', 'consensus-check', 'weekly-learning-plan', 'blindspot-scan', 'common-factors-monthly']));
    expect(res.body.templates.filter((t: any) => t.category === '探索').map((t: any) => t.id)).toEqual(['explore-research', 'explore-compare', 'explore-decide', 'explore-plan', 'explore-learn', 'explore-writeup']);
    expect(res.body.templates.filter((t: any) => t.category === '投资')).toHaveLength(9);
    expect(res.body.templates[0]).toHaveProperty('nodeCount');
  });

  it('every built-in template instantiates and validates with no issues', async () => {
    const catalog = (await t.call('GET', '/api/workflows/catalog')).body;
    const knownTypes = new Set(catalog.nodes.map((n: any) => n.type));
    for (const tpl of catalog.templates) {
      const created = await t.call('POST', '/api/workflows', { templateId: tpl.id });
      expect(created.status, `template ${tpl.id}`).toBe(200);
      expect(created.body.enabled, `template ${tpl.id} starts disabled`).toBe(false);
      const fresh = await t.call('GET', `/api/workflows/${created.body.id}`);
      expect(fresh.body.issues, `template ${tpl.id} issues`).toEqual([]);
      for (const n of fresh.body.graph.nodes) expect(knownTypes.has(n.type), `${tpl.id}: ${n.type}`).toBe(true);
    }
  });

  it('an unknown templateId returns 404', async () => {
    expect((await t.call('POST', '/api/workflows', { templateId: 'nope' })).status).toBe(404);
  });
});

describe('workflow validation at the API boundary', () => {
  it('invalid cron is rejected', async () => {
    const res = await t.call('POST', '/api/workflows', { name: 'bad cron', graph: { nodes: [N('trigger', 'trigger')], edges: [] }, trigger: { type: 'schedule', cron: 'not a cron' } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_CRON');
  });

  it('a graph that fails validation cannot be run', async () => {
    const wf = await createWorkflow({ name: 'no trigger', graph: { nodes: [N('x', 'data', { source: 'inbox' })], edges: [] } });
    const res = await t.call('POST', `/api/workflows/${wf.id}/run`, {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WORKFLOW_INVALID');
  });

  it('enabling an invalid workflow through PATCH is rejected', async () => {
    const wf = await createWorkflow({ name: 'bad enable', graph: { nodes: [N('trigger', 'trigger'), N('a', 'nope')], edges: [E('trigger', 'a')] } });
    const res = await t.call('PATCH', `/api/workflows/${wf.id}/enabled`, { enabled: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WORKFLOW_INVALID');
  });

  it('rejects duplicate edge IDs at the API boundary', async () => {
    const res = await t.call('POST', '/api/workflows', { name: 'duplicate edges', graph: {
      nodes: [N('trigger', 'trigger'), N('a', 'inbox', { title: 'a', body: 'a' }), N('b', 'inbox', { title: 'b', body: 'b' })],
      edges: [{ id: 'same', source: 'trigger', target: 'a' }, { id: 'same', source: 'trigger', target: 'b' }],
    } });
    expect(res.status).toBe(200);
    expect((await t.call('GET', `/api/workflows/${res.body.id}`)).body.issues).toContainEqual(expect.objectContaining({ message: '连线 ID「same」重复' }));
    const started = await t.call('POST', `/api/workflows/${res.body.id}/run`, {});
    expect(started.status).toBe(400);
    expect(started.body.error.code).toBe('WORKFLOW_INVALID');
  });

  // BUG (see report): POST /api/workflows stores enabled:true without running validate(),
  // unlike PUT and PATCH /enabled which refuse to enable an invalid graph.
  it('creating a workflow with enabled:true validates the graph first', async () => {
    const res = await t.call('POST', '/api/workflows', {
      name: 'enabled but broken', enabled: true,
      graph: { nodes: [N('trigger', 'trigger'), N('a', 'nope')], edges: [E('trigger', 'a')] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('WORKFLOW_INVALID');
  });

  it('required inputs are enforced and passed to the trigger output', async () => {
    const wf = await createWorkflow({
      name: 'needs url', graph: { nodes: [N('trigger', 'trigger')], edges: [] },
      inputs: [{ key: 'url', label: '链接', type: 'url', required: true }],
    });
    const missing = await t.call('POST', `/api/workflows/${wf.id}/run`, { input: {} });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('INPUT_REQUIRED');

    const started = await t.call('POST', `/api/workflows/${wf.id}/run`, { input: { url: 'https://example.com/a' } });
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    expect(run.output.input).toEqual({ url: 'https://example.com/a' });
    expect(run.output.date).toBe(today());
  });
});

describe('workflow execution without AI', () => {
  let workflowId = '';
  let seededTask = '';

  beforeAll(async () => {
    workflowId = (await createWorkflow({ name: '分支测试', graph: branchingGraph() })).id;
    const issues = (await t.call('GET', `/api/workflows/${workflowId}`)).body.issues;
    expect(issues).toEqual([]);
  });

  it('true branch runs, false branch is skipped, inbox receives the rendered template', async () => {
    seededTask = (await t.call('POST', '/api/tasks', { title: '逾期的事', dueDate: addDays(today(), -1) })).body.id;
    const started = await t.call('POST', `/api/workflows/${workflowId}/run`, {});
    expect(started.status).toBe(200);
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    const steps = Object.fromEntries(run.steps.map((s: any) => [s.nodeId, s]));
    expect(steps.trigger.status).toBe('succeeded');
    expect(steps.tasks.status).toBe('succeeded');
    expect(steps.calc.status).toBe('succeeded');
    expect(steps.check.status).toBe('succeeded');
    expect(steps.yes.status).toBe('succeeded');
    expect(steps.no.status).toBe('skipped');
    expect(steps.calc.output.value).toBe(1);

    const inbox = (await t.call('GET', '/api/inbox')).body.items;
    const item = inbox.find((i: any) => i.runId === started.body.runId);
    expect(item).toBeDefined();
    expect(item.title).toBe('待办 1 项');
    expect(item.body).toContain('逾期的事');
    expect(item.workflowId).toBe(workflowId);
    expect(inbox.some((i: any) => i.title === '没有待办')).toBe(false);
  });

  it('false branch runs when there is nothing due, and the true branch is skipped', async () => {
    await t.call('DELETE', `/api/tasks/${seededTask}`);
    const started = await t.call('POST', `/api/workflows/${workflowId}/run`, {});
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    const steps = Object.fromEntries(run.steps.map((s: any) => [s.nodeId, s]));
    expect(steps.yes.status).toBe('skipped');
    expect(steps.no.status).toBe('succeeded');
    const inbox = (await t.call('GET', '/api/inbox')).body.items;
    expect(inbox.some((i: any) => i.title === '没有待办' && i.runId === started.body.runId)).toBe(true);
  });

  it('runs both downstream nodes on valid unique-ID parallel paths', async () => {
    const wf = await createWorkflow({ name: 'parallel unique edges', graph: {
      nodes: [N('trigger', 'trigger'), N('left', 'inbox', { title: 'parallel-left', body: 'left' }), N('right', 'inbox', { title: 'parallel-right', body: 'right' })],
      edges: [{ id: 'trigger-left', source: 'trigger', target: 'left' }, { id: 'trigger-right', source: 'trigger', target: 'right' }],
    } });
    const started = await t.call('POST', `/api/workflows/${wf.id}/run`, {});
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    expect(Object.fromEntries(run.steps.map((step: any) => [step.nodeId, step.status]))).toMatchObject({ left: 'succeeded', right: 'succeeded' });
  });

  it('run history lists the runs for the workflow', async () => {
    const res = await t.call('GET', `/api/workflows/${workflowId}/runs`);
    expect(res.body.items.length).toBeGreaterThanOrEqual(2);
    expect(res.body.items.every((r: any) => r.workflowId === workflowId)).toBe(true);
  });

  it('a failing node stops the run by default and leaves later nodes unexecuted', async () => {
    const port = 1; // nothing listens on loopback port 1, so the connection is refused
    const wf = await createWorkflow({
      name: 'stop on error',
      graph: { nodes: [N('trigger', 'trigger'), N('bad', 'http', { method: 'GET', url: `http://127.0.0.1:${port}/x` }, { name: '抓取' }), N('after', 'inbox', { title: 'after', body: 'x' })], edges: [E('trigger', 'bad'), E('bad', 'after')] },
    });
    const started = await t.call('POST', `/api/workflows/${wf.id}/run`, {});
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('「抓取」失败');
    const ids = run.steps.map((s: any) => s.nodeId);
    expect(ids).toContain('bad');
    expect(ids).not.toContain('after');
    expect(run.steps.find((s: any) => s.nodeId === 'bad').status).toBe('failed');
  });

  it('onError: continue lets downstream nodes run with the error in scope', async () => {
    const wf = await createWorkflow({
      name: 'continue on error',
      graph: {
        nodes: [N('trigger', 'trigger'), N('bad', 'http', { method: 'GET', url: 'http://127.0.0.1:1/x' }, { onError: 'continue' }), N('after', 'inbox', { title: 'after fail', body: '{{bad.error}}' })],
        edges: [E('trigger', 'bad'), E('bad', 'after')],
      },
    });
    const started = await t.call('POST', `/api/workflows/${wf.id}/run`, {});
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    const steps = Object.fromEntries(run.steps.map((s: any) => [s.nodeId, s]));
    expect(steps.bad.status).toBe('failed');
    expect(steps.after.status).toBe('succeeded');
    const item = (await t.call('GET', '/api/inbox')).body.items.find((i: any) => i.title === 'after fail');
    expect(item.body.length).toBeGreaterThan(0);
  });

  it('retries re-run a failing http node until it succeeds, and record the attempt count', async () => {
    const srv = await startServer((_req, res, n) => {
      res.writeHead(n <= 2 ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, n }));
    });
    try {
      const wf = await createWorkflow({
        name: 'retry',
        graph: { nodes: [N('trigger', 'trigger'), N('flaky', 'http', { method: 'GET', url: `${srv.url}/api` }, { retries: 2 })], edges: [E('trigger', 'flaky')] },
      });
      const started = await t.call('POST', `/api/workflows/${wf.id}/run`, {});
      const run = await waitForRun(t, started.body.runId, 20_000);
      expect(run.status).toBe('succeeded');
      expect(srv.hits()).toBe(3);
      const step = run.steps.find((s: any) => s.nodeId === 'flaky');
      expect(step.status).toBe('succeeded');
      expect(step.usage.attempts).toBe(3);
      expect(step.output.data).toEqual({ ok: true, n: 3 });
    } finally {
      await srv.close();
    }
  }, 30_000);

  it('retries are capped: with retries 0 a 500 fails after a single attempt', async () => {
    const srv = await startServer((_req, res) => { res.writeHead(500); res.end('nope'); });
    try {
      const wf = await createWorkflow({
        name: 'no retry',
        graph: { nodes: [N('trigger', 'trigger'), N('once', 'http', { method: 'GET', url: `${srv.url}/` })], edges: [E('trigger', 'once')] },
      });
      const started = await t.call('POST', `/api/workflows/${wf.id}/run`, {});
      const run = await waitForRun(t, started.body.runId);
      expect(run.status).toBe('failed');
      expect(srv.hits()).toBe(1);
    } finally {
      await srv.close();
    }
  });

  it('cancel stops a run that is waiting on a hung request', async () => {
    const srv = await startServer(() => { /* never respond */ });
    try {
      const wf = await createWorkflow({
        name: 'hang',
        graph: { nodes: [N('trigger', 'trigger'), N('hang', 'http', { method: 'GET', url: `${srv.url}/` })], edges: [E('trigger', 'hang')] },
      });
      const started = await t.call('POST', `/api/workflows/${wf.id}/run`, {});
      const runId = started.body.runId as string;
      const deadline = Date.now() + 10_000;
      for (;;) {
        const run = (await t.call('GET', `/api/runs/${runId}`)).body;
        if (run.steps.some((s: any) => s.nodeId === 'hang' && s.status === 'running')) break;
        if (Date.now() > deadline) throw new Error('hang node never started');
        await new Promise((r) => setTimeout(r, 50));
      }
      expect((await t.call('POST', `/api/runs/${runId}/cancel`)).status).toBe(200);
      const run = await waitForRun(t, runId, 10_000);
      expect(run.status).toBe('cancelled');
    } finally {
      await srv.close();
    }
  }, 30_000);
});

describe('test-node endpoint', () => {
  const graph = {
    nodes: [N('trigger', 'trigger'), N('calc', 'code', { code: 'return { value: 42 };' })],
    edges: [E('trigger', 'calc')],
  };

  it('runs one node against upstream data without persisting a run', async () => {
    const wf = await createWorkflow({ name: 'probe', graph });
    const before = (await t.call('GET', `/api/workflows/${wf.id}/runs`)).body.items.length;
    const res = await t.call('POST', `/api/workflows/${wf.id}/test-node`, { graph, nodeId: 'calc', input: {} });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.output.value).toBe(42);
    expect(res.body.upstream).toEqual(expect.arrayContaining(['input', 'trigger']));
    const after = (await t.call('GET', `/api/workflows/${wf.id}/runs`)).body.items.length;
    expect(after).toBe(before);
  });

  it('reports a node failure as ok:false with the message', async () => {
    const wf = await createWorkflow({ name: 'probe-fail', graph: { nodes: [N('trigger', 'trigger'), N('boom', 'code', { code: 'throw new Error("boom-here")' })], edges: [E('trigger', 'boom')] } });
    const res = await t.call('POST', `/api/workflows/${wf.id}/test-node`, { graph: { nodes: [N('trigger', 'trigger'), N('boom', 'code', { code: 'throw new Error("boom-here")' })], edges: [E('trigger', 'boom')] }, nodeId: 'boom', input: {} });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toContain('boom-here');
  });

  it('an unknown node id returns 404', async () => {
    const wf = await createWorkflow({ name: 'probe-404', graph });
    const res = await t.call('POST', `/api/workflows/${wf.id}/test-node`, { graph, nodeId: 'ghost', input: {} });
    expect(res.status).toBe(404);
  });
});

describe('code node sandbox', () => {
  it('a code node that loops forever is stopped by the 2 second timeout', async () => {
    const graph = { nodes: [N('trigger', 'trigger'), N('spin', 'code', { code: 'while (true) {}' })], edges: [E('trigger', 'spin')] };
    const wf = await createWorkflow({ name: 'spin', graph });
    const res = await t.call('POST', `/api/workflows/${wf.id}/test-node`, { graph, nodeId: 'spin', input: {} });
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toMatch(/代码执行出错/);
  }, 20_000);

  it('the code node cannot reach the host process', async () => {
    const graph = { nodes: [N('trigger', 'trigger'), N('probe', 'code', { code: 'return { value: typeof process, text: "x" };' })], edges: [E('trigger', 'probe')] };
    const wf = await createWorkflow({ name: 'probe-sandbox', graph });
    const res = await t.call('POST', `/api/workflows/${wf.id}/test-node`, { graph, nodeId: 'probe', input: {} });
    expect(res.body.ok).toBe(true);
    expect(res.body.output.value).toBe('undefined');
  });
});

describe('scheduling toggles', () => {
  it('enabling a schedule workflow sets next_run_at and disabling clears it', async () => {
    const created = await t.call('POST', '/api/workflows', { templateId: 'daily-brief' });
    const on = await t.call('PATCH', `/api/workflows/${created.body.id}/enabled`, { enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.enabled).toBe(true);
    expect(on.body.nextRunAt).not.toBeNull();
    const off = await t.call('PATCH', `/api/workflows/${created.body.id}/enabled`, { enabled: false });
    expect(off.body.nextRunAt).toBeNull();
  });

  it('delete removes the workflow', async () => {
    const wf = await createWorkflow({ name: 'temp', graph: { nodes: [N('trigger', 'trigger')], edges: [] } });
    expect((await t.call('DELETE', `/api/workflows/${wf.id}`)).status).toBe(200);
    expect((await t.call('GET', `/api/workflows/${wf.id}`)).status).toBe(404);
  });
});
