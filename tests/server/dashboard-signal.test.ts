import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// The home 「等你处理」 list shows the body's combined warning (resting heart rate up and heart-rate variability down
// against the person's own baseline, health/signals.ts), and only that: a single metric off its baseline stays on the
// health page.

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_dash_signal' }); }, 120_000);
afterAll(async () => { await t?.close(); });

const DAY = 86_400_000;
const localDay = (n: number) => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60000 - n * DAY).toISOString().slice(0, 10); };
async function fill(metric: string, value: (daysAgo: number) => number) {
  await t.db.query('DELETE FROM health_metrics WHERE metric=$1', [metric]);
  for (let n = 1; n <= 31; n++) await t.db.query("INSERT INTO health_metrics(metric,value,unit,day,recorded_at,source) VALUES ($1,$2,'',$3,$3::date + interval '8 hours','test')", [metric, value(n), localDay(n)]);
}
const signalItems = async () => { const res = await t.call('GET', '/api/dashboard'); expect(res.status).toBe(200); return (res.body.attention as { kind: string; href: string }[]).filter((a) => a.kind === 'signal'); };

describe('dashboard attention: body signal', () => {
  it('has no signal item without health records', async () => {
    expect(await signalItems()).toHaveLength(0);
  });

  it('has no signal item when only resting heart rate is off its baseline', async () => {
    await fill('resting_hr', (n) => (n <= 3 ? 62 : 52 + (n % 4)));
    await fill('hrv', (n) => 58 + (n % 6));
    expect(await signalItems()).toHaveLength(0);
  });

  it('shows one item linking to the health page when heart rate is up and variability is down together', async () => {
    await fill('resting_hr', (n) => (n <= 3 ? 62 : 52 + (n % 4)));
    await fill('hrv', (n) => (n <= 3 ? 32 : 58 + (n % 6)));
    const items = await signalItems();
    expect(items).toHaveLength(1);
    expect(items[0].href).toBe('/health');
  });

  it('drops the item again once the last three days are back at baseline', async () => {
    await fill('resting_hr', (n) => 52 + (n % 4));
    await fill('hrv', (n) => 58 + (n % 6));
    expect(await signalItems()).toHaveLength(0);
  });
});
