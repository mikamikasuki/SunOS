import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Inbox notices for scheduled runs that fail or were missed. No model; the failing step fetches a reserved .invalid host.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { t?.ctx.engine.stopScheduler(); await t?.close(); });

const inboxFor = async (workflowId: string) => (await t.db.query('SELECT title, body FROM inbox_items WHERE workflow_id=$1 ORDER BY created_at', [workflowId])).rows;
const waitForRun = async (workflowId: string) => {
  for (let i = 0; i < 100; i++) {
    const run = (await t.db.query("SELECT status FROM workflow_runs WHERE workflow_id=$1 AND status IN ('failed','succeeded','cancelled')", [workflowId])).rows[0];
    if (run) return run.status;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('run did not finish');
};

const failing = { nodes: [
  { id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} },
  { id: 'h', type: 'http', name: '抓取', position: { x: 0, y: 100 }, config: { url: 'https://feed.invalid/x', method: 'GET' } },
  { id: 'box', type: 'inbox', name: '发到收件箱', position: { x: 0, y: 200 }, config: { title: '周报', body: '{{h.text}}' } },
], edges: [{ id: 'e1', source: 'trigger', target: 'h' }, { id: 'e2', source: 'h', target: 'box' }] };

describe('scheduled workflow notices', () => {
  it('tells the user when a scheduled run fails, once, and stays quiet for manual runs', async () => {
    const w = (await t.call('POST', '/api/workflows', { name: '每周周报', description: '', icon: 'x', graph: failing, trigger: { type: 'schedule', cron: '0 8 * * 1' } })).body;
    await t.db.query('UPDATE workflows SET enabled=true WHERE id=$1', [w.id]);
    await t.ctx.engine.start(w.id, { trigger: 'manual' });
    expect(await waitForRun(w.id)).toBe('failed');
    expect(await inboxFor(w.id)).toEqual([]);
    await t.db.query('DELETE FROM workflow_runs WHERE workflow_id=$1', [w.id]);
    for (let i = 0; i < 2; i++) {
      await t.ctx.engine.start(w.id, { trigger: 'schedule' });
      expect(await waitForRun(w.id)).toBe('failed');
      await t.db.query('DELETE FROM workflow_runs WHERE workflow_id=$1', [w.id]);
    }
    const inbox = await inboxFor(w.id);
    expect(inbox).toHaveLength(1);
    expect(inbox[0].title).toBe('「每周周报」定时运行失败');
    expect(inbox[0].body).toContain('抓取');
  });

  it('tells the user about a planned time missed while the server was not running, without running it', async () => {
    const w = (await t.call('POST', '/api/workflows', { name: '每日日报', description: '', icon: 'x', graph: failing, trigger: { type: 'schedule', cron: '0 8 * * *' } })).body;
    await t.db.query("UPDATE workflows SET enabled=true, next_run_at=now() - interval '3 hours', last_run_at=now() - interval '27 hours' WHERE id=$1", [w.id]);
    await t.ctx.engine.startScheduler();
    const inbox = await inboxFor(w.id);
    expect(inbox.map((m: any) => m.title)).toEqual(['「每日日报」错过了一次定时运行']);
    expect((await t.db.query('SELECT count(*)::int AS n FROM workflow_runs WHERE workflow_id=$1', [w.id])).rows[0].n).toBe(0);
    // A run after the planned time means nothing was missed.
    const other = (await t.call('POST', '/api/workflows', { name: '已运行', description: '', icon: 'x', graph: failing, trigger: { type: 'schedule', cron: '0 8 * * *' } })).body;
    await t.db.query("UPDATE workflows SET enabled=true, next_run_at=now() - interval '3 hours', last_run_at=now() - interval '2 hours' WHERE id=$1", [other.id]);
    await t.ctx.engine.startScheduler();
    expect(await inboxFor(other.id)).toEqual([]);
  });
});
