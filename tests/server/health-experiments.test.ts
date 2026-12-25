import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { diffP, evaluateExperiment, MIN_BASE, MIN_KEPT, type Experiment } from '../../apps/server/src/thinking/experiments.js';
import type { DayValues, Metric } from '../../apps/server/src/thinking/patterns.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 自己做对照实验 (apps/server/src/thinking/experiments.ts and /api/health/experiments). Pure rules first, then the route.
// No model calls. Pure fixtures use fixed dates; the API section uses the real clock through today().

const START = '2026-10-01';
const at = (n: number) => addDays(START, n);

/** Days from offset `from` to `to` (inclusive) relative to START; values come from per-offset functions. */
function world(fns: { sleep?: (i: number) => number | undefined; mood?: (i: number) => number | undefined }, from = -28, to = 12): DayValues[] {
  return Array.from({ length: to - from + 1 }, (_, k) => {
    const i = from + k;
    return { day: at(i), sleep: fns.sleep?.(i), mood: fns.mood?.(i) };
  });
}

const exp = (over: Partial<Experiment> = {}): Experiment => ({
  id: 'e1', x: 'sleep', y: 'mood', lag: 0, target: 7, start: START, days: 7, createdAt: '2026-09-30T00:00:00.000Z', ...over,
});

// Window: sleep 8 on offsets 0..5 (kept), 6 on offset 6 (not kept). Baseline: offsets -28..-1.
const sleepWindow = (i: number) => (i >= 0 && i <= 5 ? 8 : i === 6 ? 6 : undefined);
const alternating23 = (i: number) => (Math.abs(i) % 2 ? 2 : 3); // 14 twos and 14 threes over -28..-1: mean 2.5

describe('diffP (pure)', () => {
  it('gives p near 1 for identical groups', () => {
    const a = [1, 2, 3, 4, 5, 2, 3];
    expect(diffP(a, [...a])).toBeGreaterThan(0.9);
  });

  it('gives p < 0.01 for clearly separated groups', () => {
    const a = [3, 4, 5, 4, 3, 5, 4]; // 7 values around 4
    const b = [1, 2, 2, 1, 3, 2, 2, 1, 3, 2, 2, 1, 2, 3, 2, 2, 1, 2, 3, 2]; // 20 values around 2
    expect(diffP(a, b)).toBeLessThan(0.01);
  });

  it('is deterministic: the same input gives the same p', () => {
    const a = [3, 4, 5, 4, 3, 5];
    const b = [2, 3, 2, 1, 2, 3, 2, 2];
    expect(diffP(a, b)).toBe(diffP(a, b));
  });
});

describe('evaluateExperiment (pure)', () => {
  it('is running before the last day, with dayOf counted from the start day and kept only for complete days', () => {
    const r = evaluateExperiment(exp(), world({ sleep: sleepWindow, mood: alternating23 }), at(3));
    expect(r.state).toBe('running');
    expect(r.dayOf).toBe(3);
    // Today (offset 3) is not complete, so kept counts offsets 0..2 only.
    expect(r.kept).toBe(3);
    expect(r.caveat.length).toBeGreaterThan(0);
  });

  it('gives dayOf 0 on the start day', () => {
    expect(evaluateExperiment(exp(), world({ sleep: sleepWindow }), at(0)).dayOf).toBe(0);
  });

  it('caps dayOf at the number of days once finished', () => {
    expect(evaluateExperiment(exp(), world({ sleep: sleepWindow, mood: alternating23 }), at(30)).dayOf).toBe(7);
  });

  it('is still running on the last experiment day (that day is not finished)', () => {
    const r = evaluateExperiment(exp(), world({ sleep: sleepWindow, mood: alternating23 }), at(6));
    expect(r.state).toBe('running');
    expect(r.dayOf).toBe(6);
  });

  it('is effective when 6 kept days have clearly higher mood than the 20+ day baseline', () => {
    const days = world({
      sleep: sleepWindow,
      mood: (i) => (i >= 0 && i <= 5 ? 5 : i === 6 ? 1 : alternating23(i)),
    });
    const r = evaluateExperiment(exp(), days, at(8));
    expect(r.state).toBe('effective');
    expect(r.kept).toBe(6);
    expect(r.during).toBe(5);
    expect(r.before).toBe(2.5);
    expect(r.change).toBeGreaterThan(0);
    expect(r.p).toBeLessThan(0.05);
    expect(r.caveat.length).toBeGreaterThan(0);
  });

  it('is no_difference when kept-day mood equals the baseline noise', () => {
    const noise = [3, 2, 4];
    const days = world({
      sleep: sleepWindow,
      mood: (i) => (i >= 0 && i <= 5 ? noise[i % 3] : noise[Math.abs(i) % 3]),
    });
    const r = evaluateExperiment(exp(), days, at(8));
    expect(r.state).toBe('no_difference');
    expect(r.p).toBeGreaterThan(0.05);
  });

  it('is no_difference, not effective, when the clear change goes the wrong way', () => {
    const days = world({
      sleep: sleepWindow,
      mood: (i) => (i >= 0 && i <= 6 ? 2 : i % 2 ? 5 : 4), // baseline mean 4.5, kept mood 2
    });
    const r = evaluateExperiment(exp(), days, at(8));
    expect(r.change).toBeLessThan(0);
    expect(r.p).toBeLessThan(0.05);
    expect(r.state).toBe('no_difference');
  });

  it('is insufficient with only 4 kept days', () => {
    const days = world({
      sleep: (i) => (i >= 0 && i <= 3 ? 8 : 6),
      mood: (i) => (i >= 0 && i <= 6 ? 5 : alternating23(i)),
    });
    const r = evaluateExperiment(exp(), days, at(8));
    expect(r.kept).toBe(4);
    expect(r.keptNeeded).toBe(MIN_KEPT);
    expect(r.state).toBe('insufficient');
  });

  it('is insufficient with only 9 baseline days of mood', () => {
    const days = world({
      sleep: sleepWindow,
      mood: (i) => (i >= 0 && i <= 6 ? 5 : i >= -28 && i <= -20 ? 2 : undefined),
    });
    const r = evaluateExperiment(exp(), days, at(8));
    expect(r.baselineDays).toBe(9);
    expect(r.baselineDays).toBeLessThan(MIN_BASE);
    expect(r.state).toBe('insufficient');
  });

  it('leaves out days where x is below target even if y is recorded', () => {
    const days = world({
      // offset 2 is below target; its mood is 1 and must not pull the kept mean down
      sleep: (i) => (i >= 0 && i <= 5 ? (i === 2 ? 5 : 8) : i === 6 ? 6 : undefined),
      mood: (i) => (i === 2 ? 1 : i >= 0 && i <= 6 ? 5 : alternating23(i)),
    });
    const r = evaluateExperiment(exp(), days, at(8));
    expect(r.kept).toBe(5);
    expect(r.during).toBe(5);
  });

  it('with lag 1 reads y from the next day', () => {
    // Kept days are offsets 0..5, so lag 1 reads mood at 1..6 (all 5). Lag 0 would include the 1 on offset 0.
    const days = world({
      sleep: sleepWindow,
      mood: (i) => (i === 0 ? 1 : i >= 1 && i <= 6 ? 5 : alternating23(i)),
    });
    const lagged = evaluateExperiment(exp({ lag: 1 }), days, at(8));
    const same = evaluateExperiment(exp({ lag: 0 }), days, at(8));
    expect(lagged.kept).toBe(6);
    expect(lagged.during).toBe(5);
    expect(same.during).not.toBe(5);
  });

  it('uses exactly the 28 days before the start as baseline', () => {
    // offset -29 has mood 1; if it were used, the baseline mean would be 57 / 29, not 2.
    const days = world({
      sleep: sleepWindow,
      mood: (i) => (i === -29 ? 1 : i >= -28 && i <= -1 ? 2 : i >= 0 && i <= 6 ? 5 : undefined),
    }, -35, 12);
    const r = evaluateExperiment(exp(), days, at(8));
    expect(r.baselineDays).toBe(28);
    expect(r.before).toBe(2);
  });

  it('always carries the caveat text', () => {
    const results = [
      evaluateExperiment(exp(), [], at(3)),
      evaluateExperiment(exp(), [], at(30)),
    ];
    for (const r of results) expect(r.caveat).toMatch(/对比/);
  });
});

// ---- API ----

describe('experiments API', () => {
  let t: TestApp;
  const createdIds: string[] = [];

  const writeItems = (items: unknown[]) =>
    t.db.query('INSERT INTO settings(key,value) VALUES ($1,$2::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', ['health_experiments', JSON.stringify({ items })]);

  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_test_experiments' });
  }, 120_000);

  afterAll(async () => {
    await t?.close();
  });

  it('GET with no experiments returns an empty list', async () => {
    const res = await t.call('GET', '/api/health/experiments');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
  });

  it('POST a valid experiment returns it with start = today; GET lists it as running', async () => {
    const res = await t.call('POST', '/api/health/experiments', { x: 'sleep', y: 'mood', target: 7, days: 7 });
    expect(res.status).toBe(200);
    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.start).toBe(today());
    createdIds.push(res.body.id);

    const list = await t.call('GET', '/api/health/experiments');
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].result.state).toBe('running');
  });

  it('rejects the same x/y again while it is running with 409 EXPERIMENT_RUNNING', async () => {
    const res = await t.call('POST', '/api/health/experiments', { x: 'sleep', y: 'mood', target: 6, days: 5 });
    expect(res.status).toBe(409);
    expect(res.raw).toContain('EXPERIMENT_RUNNING');
  });

  it('accepts a different pair while another is running', async () => {
    const res = await t.call('POST', '/api/health/experiments', { x: 'steps', y: 'mood', target: 8000, days: 5 });
    expect(res.status).toBe(200);
    createdIds.push(res.body.id);
  });

  it('rejects invalid input with 400', async () => {
    const bad: Record<string, unknown>[] = [
      { x: 'sleep', y: 'sleep', target: 7, days: 7 },
      { x: 'sleep', y: 'mood', target: 7, days: 4 },
      { x: 'sleep', y: 'mood', target: 7, days: 22 },
      { x: 'sleep', y: 'mood', target: 0, days: 7 },
      { x: 'sleep', y: 'mood', target: -3, days: 7 },
      { x: 'water', y: 'mood', target: 7, days: 7 },
    ];
    for (const body of bad) {
      const res = await t.call('POST', '/api/health/experiments', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('keeps only the newest 10 experiments', async () => {
    // Ten finished older experiments (start 60 to 51 days ago, 5 days each), newest first in storage.
    const older = Array.from({ length: 10 }, (_, i) => ({
      id: randomUUID(), x: 'sleep', y: 'mood', lag: 0, target: 7, start: addDays(today(), -60 + i), days: 5, createdAt: '2026-01-01T00:00:00.000Z',
    }));
    const oldest = older.at(-1)!.id;
    await writeItems(older);

    const res = await t.call('POST', '/api/health/experiments', { x: 'done', y: 'mood', target: 1, days: 6 });
    expect(res.status).toBe(200);
    createdIds.push(res.body.id);

    const list = await t.call('GET', '/api/health/experiments');
    expect(list.body.items).toHaveLength(10);
    expect(list.body.items[0].id).toBe(res.body.id);
    expect(list.body.items.map((e: any) => e.id)).not.toContain(oldest);
  });

  it('DELETE removes an experiment; unknown uuid is 404; non-uuid is 400', async () => {
    const target = createdIds.at(-1)!;
    const ok = await t.call('DELETE', `/api/health/experiments/${target}`);
    expect(ok.status).toBe(200);
    const list = await t.call('GET', '/api/health/experiments');
    expect(list.body.items.map((e: any) => e.id)).not.toContain(target);

    const missing = await t.call('DELETE', `/api/health/experiments/${randomUUID()}`);
    expect(missing.status).toBe(404);

    const notUuid = await t.call('DELETE', '/api/health/experiments/not-a-uuid');
    expect(notUuid.status).toBe(400);
  });

  it('an experiment with a start 10 days ago, 7 days long, evaluates to effective through GET', async () => {
    const start = addDays(today(), -10);
    const end = addDays(start, 6);
    const id = randomUUID();
    await writeItems([{ id, x: 'sleep', y: 'mood', lag: 0, target: 7, start, days: 7, createdAt: '2026-01-01T00:00:00.000Z' }]);

    // Baseline: 28 days before start, mood alternating 2 and 3.
    for (let i = 1; i <= 28; i++) {
      const day = addDays(start, -i);
      await t.db.query("INSERT INTO journal_entries(entry_date, kind, data) VALUES ($1, 'mood', $2::jsonb)", [day, JSON.stringify({ mood: i % 2 ? 2 : 3 })]);
    }
    // Window: sleep 8 on the first six days (kept), 6 on the last; mood 5 on kept days, 1 on the last.
    for (let d = start, i = 0; d <= end; d = addDays(d, 1), i++) {
      const kept = i < 6;
      await t.db.query("INSERT INTO journal_entries(entry_date, kind, data) VALUES ($1, 'sleep', $2::jsonb)", [d, JSON.stringify({ hours: kept ? 8 : 6 })]);
      await t.db.query("INSERT INTO journal_entries(entry_date, kind, data) VALUES ($1, 'mood', $2::jsonb)", [d, JSON.stringify({ mood: kept ? 5 : 1 })]);
    }

    const res = await t.call('GET', '/api/health/experiments');
    expect(res.status).toBe(200);
    const result = res.body.items[0].result;
    expect(result.state).toBe('effective');
    expect(result.kept).toBe(6);
    expect(result.change).toBeGreaterThan(0);
    expect(result.p).toBeLessThan(0.05);
    expect(result.baselineDays).toBe(28);
  });
});
