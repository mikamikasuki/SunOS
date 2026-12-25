import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// Feature 2.5: a failed scheduled run leaves an unread inbox item with a link that asks the assistant
// to look at the run. Manual runs must not create that item. No model is called: the http step
// fetches a reserved .invalid host, so it fails without network access.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_ask' }); }, 120_000);
afterAll(async () => { t?.ctx.engine.stopScheduler(); await t?.close(); });

const graph = {
  nodes: [
    { id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} },
    { id: 'fetch', type: 'http', name: '抓取新闻', position: { x: 0, y: 100 }, config: { url: 'https://news.invalid/today', method: 'GET' } },
    { id: 'box', type: 'inbox', name: '发到收件箱', position: { x: 0, y: 200 }, config: { title: '今日新闻', body: '{{fetch.text}}' } },
  ],
  edges: [
    { id: 'e1', source: 'trigger', target: 'fetch' },
    { id: 'e2', source: 'fetch', target: 'box' },
  ],
};

const inboxFor = async (workflowId: string) =>
  (await t.db.query('SELECT id, title, body, read_at FROM inbox_items WHERE workflow_id=$1 ORDER BY created_at', [workflowId])).rows;

describe('scheduled failure inbox item carries an ask link', () => {
  it('creates an unread inbox item with a link to the failed run, and manual failures add none', async () => {
    const created = await t.call('POST', '/api/workflows', {
      name: '晨间新闻',
      description: '',
      icon: 'x',
      graph,
      trigger: { type: 'manual' },
      enabled: false,
    });
    expect(created.status).toBe(200);
    const workflowId: string = created.body.id;

    // start() with trigger 'schedule' requires an enabled workflow whose trigger is a schedule.
    await t.db.query(
      'UPDATE workflows SET enabled=true, trigger=$2::jsonb WHERE id=$1',
      [workflowId, JSON.stringify({ type: 'schedule', cron: '0 9 * * *' })],
    );

    const runId: string = await t.ctx.engine.start(workflowId, { trigger: 'schedule' });
    const run = await waitForRun(t, runId);
    expect(run.status).toBe('failed');

    const scheduledTitle = '「晨间新闻」定时运行失败';
    const items = await inboxFor(workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe(scheduledTitle);
    expect(items[0].read_at).toBeNull();
    expect(items[0].body).toContain(`/workflows/${workflowId}?run=${runId}&ask=1`);
    expect(items[0].body).toContain('让助手看看原因');

    // A manual run that fails must not add another inbox item.
    await t.db.query('UPDATE workflows SET enabled=false, trigger=$2::jsonb WHERE id=$1', [workflowId, JSON.stringify({ type: 'manual' })]);
    const manual = await t.call('POST', `/api/workflows/${workflowId}/run`, {});
    expect(manual.status).toBe(200);
    const manualRun = await waitForRun(t, manual.body.runId);
    expect(manualRun.status).toBe('failed');

    const after = await inboxFor(workflowId);
    expect(after).toHaveLength(1);
    expect(after[0].title).toBe(scheduledTitle);
  });
});
