import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// The belief entries of GET /api/dashboard attention: active beliefs whose recheck date has arrived.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_dashboard_beliefs' }); }, 120_000);
afterAll(async () => { await t?.close(); });
afterEach(async () => { await t.db.query('DELETE FROM beliefs'); });

async function beliefItems() {
  const res = await t.call('GET', '/api/dashboard');
  expect(res.status).toBe(200);
  return (res.body.attention as any[]).filter((a) => a.kind === 'belief');
}

describe('dashboard attention: beliefs', () => {
  it('shows a belief whose recheck date is today, linking to the due view', async () => {
    const created = await t.call('POST', '/api/beliefs', { statement: '租金涨幅会低于收入增速', recheckOn: today() });
    expect(created.status).toBe(201);
    const items = await beliefItems();
    expect(items).toHaveLength(1);
    expect(items[0].href).toBe('/beliefs?view=due');
    expect(items[0].title).toContain('租金涨幅会低于收入增速');
  });

  it('does not show a belief due tomorrow, nor a settled one', async () => {
    await t.call('POST', '/api/beliefs', { statement: '明天才复查的判断', recheckOn: addDays(today(), 1) });
    const settled = await t.call('POST', '/api/beliefs', { statement: '已经定论的判断', recheckOn: today() });
    expect(settled.status).toBe(201);
    await t.db.query("UPDATE beliefs SET status='confirmed' WHERE id=$1", [settled.body.id]);
    expect(await beliefItems()).toEqual([]);
  });
});
