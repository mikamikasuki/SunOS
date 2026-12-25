import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// The 'stalled' source of the data node, run as a one-node workflow (trigger → data) on an isolated database.
// Tasks are inserted with SQL so created_at can be set to 40 days ago. No model is called.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_stalled' }); }, 120_000);
afterAll(async () => { await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, name: id, position: pos, config });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

async function runStalled() {
  const wf = await t.call('POST', '/api/workflows', { name: 'stalled probe', graph: { nodes: [N('trigger', 'trigger'), N('stalled', 'data', { source: 'stalled' })], edges: [E('trigger', 'stalled')] } });
  expect(wf.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input: {} });
  expect(started.status).toBe(200);
  const run = await waitForRun(t, started.body.runId);
  expect(run.status).toBe('succeeded');
  return run.steps.find((s: any) => s.nodeId === 'stalled')?.output as { items: any[]; text: string; count: number };
}

describe('data node source stalled', () => {
  it('lists open to-dos older than 30 days or overdue by more than 14, and nothing else', async () => {
    await t.db.query(`INSERT INTO tasks(title, status, kind, created_at) VALUES ('很久没做的事', 'todo', 'todo', now() - interval '40 days')`);
    await t.db.query(`INSERT INTO tasks(title, status, kind, created_at, due_date) VALUES ('逾期很久的事', 'todo', 'todo', now(), current_date - 20)`);
    await t.db.query(`INSERT INTO tasks(title, status, kind, created_at) VALUES ('刚建的事', 'todo', 'todo', now())`);
    await t.db.query(`INSERT INTO tasks(title, status, kind, created_at, completed_at) VALUES ('已经完成的旧事', 'done', 'todo', now() - interval '40 days', now())`);

    const out = await runStalled();
    const titles = out.items.map((i: any) => i.title).sort();
    expect(titles).toEqual(['很久没做的事', '逾期很久的事']);
    expect(out.count).toBe(2);
    expect(out.text).toContain('拖了');
    expect(out.text).toContain('逾期');
    expect(out.text).not.toContain('刚建的事');
    expect(out.text).not.toContain('已经完成的旧事');
  });
});
