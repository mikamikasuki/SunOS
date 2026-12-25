import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import {
  ALPHA, MIN_DAYS, MIN_RHO, findPatterns, holm, pairs, permutationP, ranks, spearman,
  type DayValues, type PairDef, type PairResult,
} from '../../apps/server/src/thinking/patterns.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 你的规律 (apps/server/src/thinking/patterns.ts and GET /api/patterns). Pure statistics first, then the route.
// No model calls. Fixture dates are fixed strings so the pure tests do not depend on the clock.

const START = '2026-09-01';
const dayAt = (i: number) => addDays(START, i);

/** Deterministic linear congruential generator, values in [0, 1). */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Consecutive days from START, built from a per-index record. */
function series(n: number, fn: (i: number) => Partial<DayValues>): DayValues[] {
  return Array.from({ length: n }, (_, i) => ({ day: dayAt(i), ...fn(i) }));
}

const find = (results: PairResult[], x: string, y: string, lag: 0 | 1 = 0) =>
  results.find((r) => r.x === x && r.y === y && r.lag === lag)!;

describe('ranks (pure)', () => {
  it('gives tied values the average of the ranks they span', () => {
    expect(ranks([10, 20, 20, 30])).toEqual([1, 2.5, 2.5, 4]);
  });

  it('keeps the input order of the ranks', () => {
    expect(ranks([3, 1, 2])).toEqual([3, 1, 2]);
  });
});

describe('spearman (pure)', () => {
  it('is 1 for a perfectly increasing monotone pair', () => {
    expect(spearman([1, 2, 3, 4, 5], [2, 4, 6, 8, 10])).toBeCloseTo(1, 12);
  });

  it('is -1 for a perfectly decreasing pair', () => {
    expect(spearman([1, 2, 3, 4, 5], [9, 7, 5, 3, 1])).toBeCloseTo(-1, 12);
  });

  it('is 1 for a non-linear but monotone relation (x vs x cubed)', () => {
    const x = [-3, -2, -1, 0, 1, 2, 3, 4];
    expect(spearman(x, x.map((v) => v ** 3))).toBeCloseTo(1, 12);
  });

  it('matches the no-ties formula 1 - 6 * sum(d^2) / (n (n^2 - 1))', () => {
    // y = [2,1,4,3,6] has ranks [2,1,4,3,5]; d = [-1,1,-1,1,0], sum d^2 = 4, so rho = 1 - 24 / 120 = 0.8
    expect(spearman([1, 2, 3, 4, 5], [2, 1, 4, 3, 6])).toBeCloseTo(0.8, 12);
  });

  it('handles ties by Pearson on ranks (hand-computed 0.82)', () => {
    // x ranks: [1,2,3,4,5]. y = [5,6,7,8,7] ranks: [1,2,3.5,5,3.5].
    // Means 3 and 3. Deviations dx = [-2,-1,0,1,2], dy = [-2,-1,0.5,2,0.5].
    // num = 4+1+0+2+1 = 8, sum dx^2 = 10, sum dy^2 = 9.5, rho = 8 / sqrt(95) = 0.8207.
    expect(spearman([1, 2, 3, 4, 5], [5, 6, 7, 8, 7])).toBeCloseTo(0.82, 2);
  });

  it('is null when either side is constant', () => {
    expect(spearman([1, 2, 3, 4], [5, 5, 5, 5])).toBeNull();
    expect(spearman([7, 7, 7, 7], [1, 2, 3, 4])).toBeNull();
  });

  it('is null on a length mismatch or fewer than 3 points', () => {
    expect(spearman([1, 2, 3], [1, 2])).toBeNull();
    expect(spearman([1, 2], [1, 2])).toBeNull();
    expect(spearman([], [])).toBeNull();
  });
});

describe('permutationP (pure)', () => {
  const x = Array.from({ length: 30 }, (_, i) => i);

  it('is deterministic for the same inputs', () => {
    const y = x.map((v) => v + (v % 5));
    expect(permutationP(x, y)).toBe(permutationP(x, y));
  });

  it('is below 0.01 for 30 strongly related points', () => {
    const rand = lcg(7);
    const y = x.map((v) => v + rand() * 3);
    const p = permutationP(x, y);
    expect(p).not.toBeNull();
    expect(p!).toBeLessThan(0.01);
  });

  it('is above 0.05 for an unrelated sequence from a seeded LCG', () => {
    const rand = lcg(20261115);
    const y = x.map(() => rand());
    const p = permutationP(x, y);
    expect(p).not.toBeNull();
    expect(p!).toBeGreaterThan(0.05);
  });

  it('is always in (0, 1]', () => {
    const rand = lcg(3);
    for (let k = 0; k < 5; k++) {
      const y = x.map(() => rand());
      const p = permutationP(x, y, 200);
      expect(p).toBeGreaterThan(0);
      expect(p).toBeLessThanOrEqual(1);
    }
  });

  it('is null for a constant side', () => {
    expect(permutationP(x, x.map(() => 4))).toBeNull();
  });
});

describe('holm (pure)', () => {
  it('adjusts [0.01, 0.04, 0.03] to [0.03, 0.06, 0.06]', () => {
    const out = holm([0.01, 0.04, 0.03]);
    expect(out[0]).toBeCloseTo(0.03, 12);
    expect(out[1]).toBeCloseTo(0.06, 12);
    expect(out[2]).toBeCloseTo(0.06, 12);
  });

  it('returns values in the input order', () => {
    const out = holm([0.04, 0.01]);
    expect(out[1]).toBeCloseTo(0.02, 12);
    expect(out[0]).toBeCloseTo(0.04, 12);
  });

  it('never exceeds 1', () => {
    expect(holm([0.5, 0.9]).every((p) => p <= 1)).toBe(true);
    expect(holm([0.9, 0.95, 0.99]).every((p) => p <= 1)).toBe(true);
  });

  it('is non-decreasing along the sorted raw p-values (step-down property)', () => {
    const raw = [0.2, 0.001, 0.03, 0.04, 0.5];
    const adjusted = holm(raw);
    const order = raw.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
    for (let k = 1; k < order.length; k++) {
      expect(adjusted[order[k].i]).toBeGreaterThanOrEqual(adjusted[order[k - 1].i]);
    }
    for (let i = 0; i < raw.length; i++) expect(adjusted[i]).toBeGreaterThanOrEqual(raw[i]);
  });
});

describe('findPatterns (pure)', () => {
  it('reports insufficient with the real count below the minimum', () => {
    const days = series(MIN_DAYS - 1, (i) => ({ sleep: 6 + i * 0.1, mood: 3 }));
    const r = find(findPatterns(days), 'sleep', 'mood');
    expect(r.n).toBe(MIN_DAYS - 1);
    expect(r.state).toBe('insufficient');
    expect(r.rho).toBeNull();
  });

  it('finds sleep to mood when mood rises with sleep (40 days, small deterministic noise)', () => {
    const rand = lcg(11);
    const days = series(40, (i) => ({
      sleep: 4 + (i % 20) * 0.35,
      mood: 1 + Math.min(4, Math.floor(i / 9) + (rand() < 0.5 ? 0 : 0)),
    }));
    // Mood tied to sleep with noise: recompute mood from sleep so the relation is clear and reproducible.
    const linked = days.map((d) => ({ ...d, mood: Math.max(1, Math.min(5, Math.round(d.sleep! - 2.5 + (rand() - 0.5)))) }));
    const r = find(findPatterns(linked), 'sleep', 'mood');
    expect(r.state).toBe('found');
    expect(r.n).toBe(40);
    expect(r.rho!).toBeGreaterThanOrEqual(0.3);
    expect(r.pAdjusted!).toBeLessThan(0.05);
    expect(r.high!).toBeGreaterThan(r.low!);
    const sleeps = linked.map((d) => d.sleep!).sort((a, b) => a - b);
    const median = (sleeps[19] + sleeps[20]) / 2;
    expect(r.split!).toBeCloseTo(median, 1);
  });

  it('reports none with rho and p filled for 40 days of unrelated values', () => {
    const rand = lcg(99);
    const days = series(40, () => ({ sleep: 5 + rand() * 3, mood: 1 + Math.floor(rand() * 5) }));
    const r = find(findPatterns(days), 'sleep', 'mood');
    expect(r.state).toBe('none');
    expect(r.rho).not.toBeNull();
    expect(r.p).not.toBeNull();
    expect(r.pAdjusted).not.toBeNull();
  });

  it('does not report a tiny but significant effect (rho about 0.15 over 200 days)', () => {
    const rand = lcg(2);
    const days = series(200, () => {
      const sleep = rand();
      const noise = rand();
      // Mixing in 15% of the shared component gives a small correlation.
      return { sleep: 4 + sleep * 4, mood: 1 + 4 * (0.15 * sleep + Math.sqrt(1 - 0.0225) * noise) };
    });
    const r = find(findPatterns(days), 'sleep', 'mood');
    expect(Math.abs(r.rho!)).toBeLessThan(MIN_RHO);
    expect(r.pAdjusted!).toBeLessThan(ALPHA);
    expect(r.state).toBe('none');
  });

  it('finds steps to sleep at lag 1 only when sleep is taken on the next day', () => {
    const rand = lcg(55);
    // Steps on day D drive sleep on day D+1 (sleep[i] = f(steps[i-1])); the same-day pair is then unrelated.
    const steps = Array.from({ length: 40 }, () => 2000 + rand() * 8000);
    const sleep = steps.map((s, i) => (i === 0 ? 5 : 4 + (steps[i - 1] - 2000) / 2000 + (rand() - 0.5) * 0.2));
    const days: DayValues[] = steps.map((s, i) => ({ day: dayAt(i), steps: s, sleep: sleep[i] }));
    const lagged = find(findPatterns(days), 'steps', 'sleep', 1);
    expect(lagged.state).toBe('found');
    expect(lagged.n).toBe(39);

    const sameDay: PairDef[] = [{ x: 'steps', y: 'sleep', lag: 0, mechanism: 'test' }];
    const same = findPatterns(days, sameDay)[0];
    expect(same.state).not.toBe('found');
  });

  it('drops the pair on a day whose next calendar day is missing from the records', () => {
    const rand = lcg(8);
    const full = series(30, (i) => ({ steps: 3000 + i * 100 + rand() * 50, sleep: 5 + i * 0.05 + rand() * 0.01 }));
    const lagDef: PairDef[] = [{ x: 'steps', y: 'sleep', lag: 1, mechanism: 'test' }];
    expect(find(findPatterns(full, lagDef), 'steps', 'sleep', 1).n).toBe(29);
    // Remove day index 15: day 14 loses its next day, day 15 is gone, day 29 has no next day either.
    const gap = full.filter((_, i) => i !== 15);
    expect(find(findPatterns(gap, lagDef), 'steps', 'sleep', 1).n).toBe(27);
  });

  it('reports none with rho null when mood is constant, without crashing', () => {
    const rand = lcg(21);
    const days = series(30, (i) => ({ sleep: 5 + rand() * 3 + i * 0.01, mood: 3 }));
    const r = find(findPatterns(days), 'sleep', 'mood');
    expect(r.state).toBe('none');
    expect(r.rho).toBeNull();
    expect(r.pAdjusted).toBeNull();
  });

  it('keeps pAdjusted at or above the raw p for every tested pair and follows it in the state', () => {
    const rand = lcg(314);
    const days = series(60, () => ({
      sleep: 4 + rand() * 4,
      steps: 1000 + rand() * 9000,
      mood: 1 + Math.floor(rand() * 5),
      done: Math.floor(rand() * 6),
    }));
    const results = findPatterns(days);
    const tested = results.filter((r) => r.p !== null);
    expect(tested.length).toBe(results.length);
    for (const r of tested) {
      expect(r.pAdjusted!).toBeGreaterThanOrEqual(r.p!);
      expect(r.pAdjusted!).toBeLessThanOrEqual(1);
      const shouldFind = r.pAdjusted! < ALPHA && Math.abs(r.rho!) >= MIN_RHO;
      expect(r.state === 'found').toBe(shouldFind);
    }
  });

  it('ignores NaN, Infinity and missing values instead of counting them', () => {
    const rand = lcg(77);
    const days = series(30, (i) => ({
      sleep: i % 5 === 0 ? NaN : 5 + rand(),
      mood: i % 7 === 0 ? Infinity : 1 + Math.floor(rand() * 5),
    }));
    const r = find(findPatterns(days), 'sleep', 'mood');
    // Day indices with a NaN sleep (0,5,...,25: 6 days) or an Infinite mood (0,7,14,21,28) are dropped.
    // Union of {0,5,10,15,20,25} and {0,7,14,21,28} has 10 elements, so 30 - 10 = 20 days remain.
    expect(r.n).toBe(20);
  });
});

describe('GET /api/patterns', () => {
  describe('on an empty database', () => {
    let t: TestApp;
    beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_patterns' }); }, 120_000);
    afterAll(async () => { await t?.close(); });

    it('returns four pairs, all insufficient with n 0', async () => {
      const res = await t.call('GET', '/api/patterns');
      expect(res.status).toBe(200);
      expect(res.body.minDays).toBe(MIN_DAYS);
      expect(res.body.pairs).toHaveLength(pairs.length);
      expect(res.body.pairs).toHaveLength(4);
      for (const p of res.body.pairs) {
        expect(p.state).toBe('insufficient');
        expect(p.n).toBe(0);
        expect(p.rho).toBeNull();
      }
    });

    it('covers the 14 days ending yesterday by default', async () => {
      const res = await t.call('GET', '/api/patterns');
      expect(res.body.to).toBe(addDays(today(), -1));
      expect(res.body.from).toBe(addDays(today(), -120));
    });
  });

  describe('with 30 days of sleep and mood', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await setupTestApp({ prefix: 'sunos_test_patterns' });
      for (let k = 1; k <= 30; k++) {
        const day = addDays(today(), -k);
        const i = 30 - k;
        await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'sleep','睡眠',$2)", [day, JSON.stringify({ hours: 4 + i * 0.2 })]);
        await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'mood','心情',$2)", [day, JSON.stringify({ mood: 1 + Math.floor(i / 6) })]);
      }
      // Today is incomplete and must not count: extreme values for today only.
      await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'sleep','睡眠',$2)", [today(), JSON.stringify({ hours: 23 })]);
      await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'mood','心情',$2)", [today(), JSON.stringify({ mood: 5 })]);
    }, 120_000);
    afterAll(async () => { await t?.close(); });

    it('finds sleep to mood and excludes today from n', async () => {
      const res = await t.call('GET', '/api/patterns');
      expect(res.status).toBe(200);
      const r = find(res.body.pairs, 'sleep', 'mood');
      expect(r.n).toBe(30);
      expect(r.state).toBe('found');
      expect(r.rho).toBeGreaterThanOrEqual(0.3);
      expect(r.pAdjusted).toBeLessThan(0.05);
      expect(r.high).toBeGreaterThan(r.low);
    });

    it('rejects an invalid days value with 400 and does not 500', async () => {
      const res = await t.call('GET', '/api/patterns?days=abc');
      expect(res.status).toBe(400);
      expect(res.body.error?.code ?? res.body.code).toBe('INVALID_QUERY');
    });

    it('rejects a fractional days value with 400', async () => {
      const res = await t.call('GET', '/api/patterns?days=1.5');
      expect(res.status).toBe(400);
    });

    it('clamps days=0 up to the 14-day minimum', async () => {
      const res = await t.call('GET', '/api/patterns?days=0');
      expect(res.status).toBe(200);
      expect(res.body.from).toBe(addDays(today(), -14));
      expect(res.body.to).toBe(addDays(today(), -1));
    });
  });

  describe('done counts start at the first completed task', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await setupTestApp({ prefix: 'sunos_test_patterns' });
      for (let k = 1; k <= 30; k++) {
        const day = addDays(today(), -k);
        await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'sleep','睡眠',$2)", [day, JSON.stringify({ hours: 6 + (k % 3) })]);
      }
      // Completed tasks only on the last 10 days (yesterday back to 10 days ago).
      for (let k = 1; k <= 10; k++) {
        const noon = new Date(`${addDays(today(), -k)}T12:00:00`).toISOString();
        await t.db.query(
          "INSERT INTO tasks(title, kind, map_id, status, completed_at) VALUES ($1, 'todo', NULL, 'done', $2)",
          [`任务 ${k}`, noon],
        );
      }
    }, 120_000);
    afterAll(async () => { await t?.close(); });

    it('counts sleep to done only from the first completed day (n 10, insufficient)', async () => {
      const res = await t.call('GET', '/api/patterns');
      expect(res.status).toBe(200);
      const r = find(res.body.pairs, 'sleep', 'done');
      expect(r.n).toBe(10);
      expect(r.state).toBe('insufficient');
    });
  });
});
