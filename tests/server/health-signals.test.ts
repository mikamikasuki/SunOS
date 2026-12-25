import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import {
  BASELINE_DAYS, MIN_BASELINE, RECENT_DAYS, bodySignals, deviation, signalMetrics, signalsText, spreadOf, weightTrend,
  type SignalDay, type SignalMetric,
} from '../../apps/server/src/health/signals.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 身体信号 (apps/server/src/health/signals.ts, GET /api/health/signals, and the chat health lookup).
// Pure rules first, then the route and the chat context. Fixture dates are fixed strings, so the pure tests do not
// depend on the clock.

const START = '2026-09-01';
const dayAt = (i: number) => addDays(START, i);

// A 31-day window: indices 0..27 are the baseline (28 days), indices 28..30 are the recent three days.
const restBase = (j: number) => 50 + (j % 5); // 50..54, median 52, MAD 1
const hrvBase = (j: number) => 58 + (j % 5); // 58..62, median 60
const sleepBase = (j: number) => 7 + ((j % 5) - 2) * 0.5; // 6..8, median 7
const stepsBase = (j: number) => 8000 + ((j % 5) - 2) * 500; // 7000..9000, median 8000

type Spec = { base: (j: number) => unknown; recent: unknown[] };
const NORMAL: Record<SignalMetric, Spec> = {
  restingHr: { base: restBase, recent: [52, 52, 52] },
  hrv: { base: hrvBase, recent: [60, 60, 60] },
  sleep: { base: sleepBase, recent: [7, 7, 7] },
  steps: { base: stepsBase, recent: [8000, 8000, 8000] },
};

/** Metrics not given are absent from every day. */
function thirtyOne(spec: Partial<Record<SignalMetric, Spec>>, weight?: (i: number) => unknown): SignalDay[] {
  return Array.from({ length: BASELINE_DAYS + RECENT_DAYS }, (_, i) => {
    const row: Record<string, unknown> = { day: dayAt(i) };
    for (const m of signalMetrics) {
      const s = spec[m];
      if (s) row[m] = i < BASELINE_DAYS ? s.base(i) : s.recent[i - BASELINE_DAYS];
    }
    if (weight) row.weight = weight(i);
    return row as unknown as SignalDay;
  });
}

const one = (metric: SignalMetric, base: (j: number) => unknown, recent: unknown[]) =>
  thirtyOne({ [metric]: { base, recent } });

const weights = (n: number, fn: (i: number) => number | null | undefined): SignalDay[] =>
  Array.from({ length: n }, (_, i) => ({ day: dayAt(i), weight: fn(i) }));

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

describe('spreadOf (pure)', () => {
  it('is 1.4826 times the median absolute deviation', () => {
    // median 52, absolute deviations [2,1,0,1,2], their median is 1
    expect(spreadOf([50, 51, 52, 53, 54])).toBeCloseTo(1.4826, 4);
  });

  it('is null when all values are identical', () => {
    expect(spreadOf([52, 52, 52, 52])).toBeNull();
  });

  it('falls back to the mean absolute deviation when more than half the values are identical', () => {
    // ten 50s and three 60s: median 50, MAD 0, mean absolute deviation 30 / 13
    const values = [...Array(10).fill(50), ...Array(3).fill(60)];
    const spread = spreadOf(values);
    expect(spread).not.toBeNull();
    expect(spread!).toBeGreaterThan(0);
    expect(spread!).toBeCloseTo(1.2533 * (30 / 13), 4);
  });
});

describe('deviation (pure)', () => {
  it('is insufficient with the baseline count reported when fewer than 14 baseline values exist', () => {
    const base = (j: number) => (j < 13 ? restBase(j) : null);
    const d = deviation(one('restingHr', base, [60, 60, 60]), 'restingHr');
    expect(d.state).toBe('insufficient');
    expect(d.baselineDays).toBe(13);
    expect(d.baseline).toBeNull();
  });

  it('is not insufficient with exactly 14 baseline values', () => {
    const base = (j: number) => (j < MIN_BASELINE ? restBase(j) : null);
    const d = deviation(one('restingHr', base, [60, 60, 60]), 'restingHr');
    expect(d.baselineDays).toBe(MIN_BASELINE);
    expect(d.state).toBe('worse');
  });

  it('is insufficient when only one recent value exists', () => {
    const d = deviation(one('restingHr', restBase, [60, null, null]), 'restingHr');
    expect(d.state).toBe('insufficient');
    expect(d.recentDays).toBe(1);
    expect(d.baselineDays).toBe(BASELINE_DAYS);
  });

  it('flags a raised resting heart rate as worse against a baseline near 52', () => {
    const d = deviation(one('restingHr', restBase, [60, 60, 60]), 'restingHr');
    expect(d.state).toBe('worse');
    expect(d.z!).toBeGreaterThanOrEqual(2);
    expect(d.baseline!).toBeCloseTo(52, 0);
    expect(d.recent).toBe(60);
  });

  it('flags a lowered resting heart rate as better', () => {
    const d = deviation(one('restingHr', restBase, [46, 46, 46]), 'restingHr');
    expect(d.state).toBe('better');
    expect(d.z!).toBeLessThanOrEqual(-2);
  });

  it('flags a sharply lowered hrv as worse and a rising hrv as better', () => {
    expect(deviation(one('hrv', hrvBase, [30, 30, 30]), 'hrv').state).toBe('worse');
    expect(deviation(one('hrv', hrvBase, [90, 90, 90]), 'hrv').state).toBe('better');
  });

  it('flags lowered sleep as worse', () => {
    expect(deviation(one('sleep', sleepBase, [4, 4, 4]), 'sleep').state).toBe('worse');
  });

  it('flags lowered steps as worse and reports steps as integers', () => {
    const d = deviation(one('steps', stepsBase, [3000.4, 3001.6, 2999.7]), 'steps');
    expect(d.state).toBe('worse');
    expect(Number.isInteger(d.baseline!)).toBe(true);
    expect(Number.isInteger(d.recent!)).toBe(true);
    expect(d.recent).toBe(3000);
    expect(d.baseline).toBe(8000);
  });

  it('is normal when the last three days are within the usual variation', () => {
    const d = deviation(one('restingHr', restBase, [51, 52, 53]), 'restingHr');
    expect(d.state).toBe('normal');
  });

  it('is unchanged by a single extreme day inside the baseline', () => {
    const clean = deviation(one('restingHr', restBase, [60, 60, 60]), 'restingHr');
    const outlier = (j: number) => (j === 4 ? 200 : restBase(j));
    const withOutlier = deviation(one('restingHr', outlier, [60, 60, 60]), 'restingHr');
    expect(withOutlier).toEqual(clean);
    expect(withOutlier.state).toBe('worse');
  });

  it('does not trigger on a single extreme day among the three recent days (median of 3)', () => {
    const d = deviation(one('restingHr', restBase, [52, 52, 200]), 'restingHr');
    expect(d.recent).toBe(52);
    expect(d.state).toBe('normal');
  });

  it('reports a constant baseline with null spread and normal state (documented rule: no variation, no judgement)', () => {
    // Documented in apps/server/src/health/signals.ts: "A baseline with no variation at all cannot say how unusual
    // a difference is", so the state is 'normal', with spread and z left null.
    const d = deviation(one('restingHr', () => 52, [60, 60, 60]), 'restingHr');
    expect(d.state).toBe('normal');
    expect(d.spread).toBeNull();
    expect(d.z).toBeNull();
    expect(d.baseline).toBe(52);
    expect(d.recent).toBe(60);
  });

  it('ignores zeros, null, NaN and negative values', () => {
    const base = (j: number) => (j < 20 ? restBase(j) : [0, null, NaN, -5][j % 4]);
    const d = deviation(one('restingHr', base, [60, 60, 0]), 'restingHr');
    expect(d.baselineDays).toBe(20);
    expect(d.recentDays).toBe(2);
    expect(d.baseline).toBe(52);
    expect(d.state).toBe('worse');
  });

  it('uses only the 28 days before the recent three: values 40 days ago have no effect', () => {
    // Index 70 is today's window end; index 30 is 40 days before it, outside the 31-day window (indices 40..70).
    const wild = Array.from({ length: 40 }, (_, i) => ({ day: dayAt(i), restingHr: 150 + i }));
    const tail = one('restingHr', restBase, [60, 60, 60]).map((row, k) => ({ ...row, day: dayAt(40 + k) }));
    const long = [...wild, ...tail];
    expect(long).toHaveLength(71);
    expect(long[30].restingHr).toBe(180);
    expect(deviation(long, 'restingHr')).toEqual(deviation(tail, 'restingHr'));
    expect(deviation(long, 'restingHr').baselineDays).toBe(BASELINE_DAYS);
  });
});

describe('weightTrend (pure)', () => {
  const NOISE = [-0.1, 0, 0.1, -0.05, 0.05];

  it('is insufficient with fewer than 6 measurements', () => {
    const w = weightTrend(weights(28, (i) => (i % 6 === 0 ? 80 : undefined)));
    expect(w.state).toBe('insufficient');
    expect(w.measurements).toBe(5);
  });

  it('is insufficient when the span is under 13 days', () => {
    const w = weightTrend(weights(10, () => 80));
    expect(w.state).toBe('insufficient');
    expect(w.measurements).toBe(10);
    expect(w.spanDays).toBe(9);
  });

  it('reports a clean decline of 0.1 kg a day as falling at about -0.7 kg a week', () => {
    const w = weightTrend(weights(28, (i) => 80 - 0.1 * i + NOISE[i % 5]));
    expect(w.state).toBe('falling');
    expect(w.perWeek!).toBeCloseTo(-0.7, 0);
    expect(Math.abs(w.perWeek! + 0.7)).toBeLessThanOrEqual(0.1);
    expect(w.from!).toBeGreaterThan(w.to!);
  });

  it('reports a rise as rising', () => {
    const w = weightTrend(weights(28, (i) => 70 + 0.1 * i + NOISE[i % 5]));
    expect(w.state).toBe('rising');
    expect(w.perWeek!).toBeGreaterThan(0);
    expect(w.to!).toBeGreaterThan(w.from!);
  });

  it('reports noisy flat weights (plus or minus 0.8 kg alternating) as steady', () => {
    const w = weightTrend(weights(28, (i) => 80 + (i % 2 ? 0.8 : -0.8)));
    expect(w.state).toBe('steady');
  });

  it('reports perfectly flat weights as steady with no NaN in any field', () => {
    const w = weightTrend(weights(28, () => 80));
    expect(w.state).toBe('steady');
    expect(w.perWeek).toBe(0);
    for (const v of [w.perWeek, w.from, w.to, w.spanDays, w.measurements]) {
      expect(v === null || Number.isFinite(v)).toBe(true);
    }
    expect(JSON.stringify(w)).not.toMatch(/NaN|Infinity/);
  });

  it('still finds a decline from measurements every 4th day', () => {
    const w = weightTrend(weights(28, (i) => (i % 4 === 0 ? 80 - 0.1 * i : undefined)));
    expect(w.measurements).toBe(7);
    expect(w.state).toBe('falling');
    expect(Math.abs(w.perWeek! + 0.7)).toBeLessThanOrEqual(0.1);
  });
});

describe('bodySignals and signalsText (pure)', () => {
  it('combines a raised resting heart rate with a lowered hrv into strain', () => {
    const s = bodySignals(thirtyOne({ restingHr: { base: restBase, recent: [60, 60, 60] }, hrv: { base: hrvBase, recent: [30, 30, 30] } }));
    expect(s.combined).toBe('strain');
  });

  it('gives no combined signal when only the resting heart rate is worse', () => {
    const s = bodySignals(thirtyOne({ restingHr: { base: restBase, recent: [60, 60, 60] }, hrv: NORMAL.hrv }));
    expect(s.combined).toBeNull();
  });

  it('gives no combined signal when only the hrv is worse', () => {
    const s = bodySignals(thirtyOne({ restingHr: NORMAL.restingHr, hrv: { base: hrvBase, recent: [30, 30, 30] } }));
    expect(s.combined).toBeNull();
  });

  it('gives the numbers, says 记录不足 for missing metrics and never prints NaN, undefined or null', () => {
    const text = signalsText(bodySignals(thirtyOne({ restingHr: { base: restBase, recent: [60, 60, 60] } })));
    expect(text).toContain('静息心率');
    expect(text).toContain('60次/分');
    expect(text).toContain('52次/分');
    expect(text).toContain('记录不足、无法对照基线的指标：心率变异性、睡眠、步数');
    expect(text).not.toMatch(/NaN|undefined|null/);
  });

  it('reports the combined strain in the text', () => {
    const text = signalsText(bodySignals(thirtyOne({ restingHr: { base: restBase, recent: [60, 60, 60] }, hrv: { base: hrvBase, recent: [30, 30, 30] } })));
    expect(text).toContain('静息心率升高和心率变异性下降同时出现');
  });

  it('says 记录不足，无法判断 and never prints NaN for an empty record', () => {
    const text = signalsText(bodySignals([]));
    expect(text).toContain('记录不足，无法判断');
    expect(text).not.toMatch(/NaN|undefined|null/);
  });
});

/** Writes 31 days of body metrics ending yesterday, with resting heart rate raised and hrv lowered in the last 3 days. */
async function seedBody(t: TestApp) {
  for (let k = 1; k <= 31; k++) {
    const day = addDays(today(), -k);
    const recent = k <= 3;
    const rows: [string, number, string][] = [
      ['resting_hr', recent ? 60 : 50 + (k % 5), 'bpm'],
      ['hrv', recent ? 40 : 58 + (k % 5), 'ms'],
      ['steps', 8000 + (k % 5) * 100, 'count'],
      ['sleep_hours', 7, 'h'],
    ];
    for (const [metric, value, unit] of rows) {
      await t.db.query(
        'INSERT INTO health_metrics(metric,value,unit,day,recorded_at,source) VALUES ($1,$2,$3,$4,$5,$6)',
        [metric, value, unit, day, `${day}T12:00:00`, 'manual'],
      );
    }
  }
  // Today is incomplete: extreme readings for today only must not count.
  await t.db.query("INSERT INTO health_metrics(metric,value,unit,day,recorded_at,source) VALUES ('resting_hr',150,'bpm',$1,$2,'manual')", [today(), `${today()}T08:00:00`]);
  await t.db.query("INSERT INTO health_metrics(metric,value,unit,day,recorded_at,source) VALUES ('hrv',5,'ms',$1,$2,'manual')", [today(), `${today()}T08:00:00`]);
}

describe('GET /api/health/signals', () => {
  describe('on an empty database', () => {
    let t: TestApp;
    beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_signals' }); }, 120_000);
    afterAll(async () => { await t?.close(); });

    it('returns four insufficient deviations, insufficient weight and no combined signal', async () => {
      const res = await t.call('GET', '/api/health/signals');
      expect(res.status).toBe(200);
      expect(res.body.deviations.map((d: any) => d.state)).toEqual(['insufficient', 'insufficient', 'insufficient', 'insufficient']);
      expect(res.body.weight.state).toBe('insufficient');
      expect(res.body.combined).toBeNull();
    });

    it('covers the 31 days ending yesterday', async () => {
      const res = await t.call('GET', '/api/health/signals');
      expect(res.body.to).toBe(addDays(today(), -1));
      expect(res.body.from).toBe(addDays(today(), -31));
    });
  });

  describe('with 31 days of body metrics', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await setupTestApp({ prefix: 'sunos_test_signals' });
      await seedBody(t);
    }, 120_000);
    afterAll(async () => { await t?.close(); });

    it('reports resting heart rate and hrv as worse and combines them into strain, ignoring today', async () => {
      const res = await t.call('GET', '/api/health/signals');
      expect(res.status).toBe(200);
      const rest = res.body.deviations.find((d: any) => d.metric === 'restingHr');
      const hrv = res.body.deviations.find((d: any) => d.metric === 'hrv');
      expect(rest.state).toBe('worse');
      expect(hrv.state).toBe('worse');
      expect(res.body.combined).toBe('strain');
      // Today's 150 bpm is outside the window: the recent value is still the 60 of the last three complete days.
      expect(rest.recent).toBe(60);
    });
  });
});

describe('chat health lookup carries the body signals', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_test_signals' });
    await seedBody(t);
  }, 120_000);
  afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

  it('sends the signals and the code-checked patterns to the model after a health lookup', async () => {
    const seen: any[] = [];
    let i = 0;
    const replies = [
      { reply: '', proposals: [], lookups: [{ type: 'health', ref: 'me' }] },
      { reply: '静息心率比本人基线升高', proposals: [], lookups: [] },
    ];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      seen.push(JSON.stringify(req));
      return answer(replies[Math.min(i++, replies.length - 1)]) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '我最近身体有什么变化？' });
    spy.mockRestore();
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[1]).toContain('身体信号');
    expect(seen[1]).toContain('本人记录里的规律');
    expect(seen[1]).toContain('60次/分');
  });
});
