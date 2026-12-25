import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

let t: TestApp;

beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_health_csv_atomicity' }); }, 120_000);
afterAll(async () => { await t?.close(); });

describe('health CSV import atomicity', () => {
  it('does not persist earlier rows or a receipt when a later row has an impossible calendar date', async () => {
    const receiptCountBefore = Number((await t.db.query(
      "SELECT count(*)::int AS count FROM health_imports WHERE source='csv'",
    )).rows[0].count);

    const response = await t.call('POST', '/api/health/import/csv', {
      text: 'date,steps\n2026-02-28,7319\n2026-02-30,8421',
    });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('HEALTH_METRIC_INVALID');
    expect(await t.db.query(
      "SELECT 1 FROM health_metrics WHERE metric='steps' AND day='2026-02-28' AND source='csv'",
    )).toMatchObject({ rowCount: 0 });

    const receiptCountAfter = Number((await t.db.query(
      "SELECT count(*)::int AS count FROM health_imports WHERE source='csv'",
    )).rows[0].count);
    expect(receiptCountAfter).toBe(receiptCountBefore);
  });
});
