import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { extractClaims, numbersOf, settleClaims } from '../../apps/server/src/thinking/verify-claims.js';
import { analyzeFirstPrinciples } from '../../apps/server/src/thinking/first-principles.js';
import { matchOption, computeDecision, type OptionInput } from '../../apps/server/src/thinking/decision-calc.js';
import { asymmetricOptions } from '../../apps/server/src/routes/training.js';
import { opposingCase } from '../../apps/server/src/thinking/opposing-case.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Regression tests for the fixes of 2026-11-14 (code review). No real model calls: ai.generate is stubbed. HTTP cases
// run against an isolated throwaway database.

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

describe('verify-claims: settleClaims', () => {
  it('downgrades a claim whose number only appears inside a different number in the evidence', () => {
    const [c] = settleClaims(
      { claims: [{ index: 1, verdict: 'supported', evidence: 1, note: '' }] },
      ['回本需要 6 个月'],
      ['2026 年行业报告'],
    );
    expect(c.verdict).toBe('unsupported');
    expect(c.evidence).toBeNull();
  });

  it('keeps a claim supported when the same number is in the cited evidence', () => {
    const [c] = settleClaims(
      { claims: [{ index: 1, verdict: 'supported', evidence: 1, note: '' }] },
      ['失业率 6%'],
      ['失业率为 6% '],
    );
    expect(c.verdict).toBe('supported');
    expect(c.evidence).toBe(1);
  });

  it('ignores thousands separators when comparing numbers', () => {
    expect(numbersOf('1,200 元')).toEqual(['1200']);
    const [c] = settleClaims(
      { claims: [{ index: 1, verdict: 'supported', evidence: 1, note: '' }] },
      ['月收入 1,200 元'],
      ['月收入 1200 元'],
    );
    expect(c.verdict).toBe('supported');
  });
});

describe('verify-claims: extractClaims', () => {
  it('extracts a sentence whose number is wrapped in Markdown bold', () => {
    const claims = extractClaims('**闭店率约 16.2%**[1]。');
    expect(claims).toHaveLength(1);
    expect(claims[0]).toContain('闭店率约 16.2%');
  });

  it('still treats written-out arithmetic as a calculation and drops it', () => {
    expect(extractClaims('8000*12 等于 9.6 万')).toEqual([]);
  });

  it('extracts a sentence whose number is not one of the numbers the person gave, even if the given number contains it', () => {
    const claims = extractClaims('通常需要 5 年才能回本[2]。', '我存款 1500 万');
    expect(claims.some((c) => c.includes('通常需要 5 年'))).toBe(true);
  });
});

describe('journal GET /api/journal date validation', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_review_journal' }); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('rejects a date that does not exist (2026-02-30) with 400 and a Chinese message', async () => {
    const res = await t.call('GET', '/api/journal?to=2026-02-30');
    expect(res.status).toBe(400);
    expect(res.raw).toContain('有效的日历日期');
  });

  it('rejects an impossible month in from (2026-13-01) with 400', async () => {
    const res = await t.call('GET', '/api/journal?from=2026-13-01');
    expect(res.status).toBe(400);
  });

  it('accepts a valid range', async () => {
    const res = await t.call('GET', '/api/journal?from=2026-01-01&to=2026-01-31');
    expect(res.status).toBe(200);
  });
});

describe('first-principles: fundamental ids', () => {
  const fundamental = (id: string, truth: string) => ({ id, truth, kind: '经济与供需', whyBedrock: '定义本身', evidence: '常识', confidence: '较确定' });

  it('keeps the first valid F-number of each id and renumbers duplicates and invalid ids to unused numbers', async () => {
    const generate = vi.fn(async (opts: any) => {
      const p = opts.schema?.properties ?? {};
      if ('fundamentals' in p) {
        return wrap({
          goal: { win: '赚钱', horizon: '一年', constraints: [] },
          fundamentals: [fundamental('F2', '事实甲'), fundamental('x', '事实乙'), fundamental('F2', '事实丙'), fundamental('F1', '事实丁')],
          quantities: [],
          assumptions: [],
        });
      }
      if ('rebuild' in p) return wrap({ rebuild: [], conclusion: '结论', nonConsensus: [], leverage: [], firstStep: '先做', premortem: [] });
      if ('downgrade' in p) return wrap({ issues: [], downgrade: [], unknowns: [], confidence: '中', confidenceWhy: '', verdict: '结论' });
      if ('checks' in p) return wrap({ checks: [] });
      return wrap({ reply: '', proposals: [], lookups: [] });
    });
    const ai = { generate } as any;

    const fp = await analyzeFirstPrinciples(ai, { topic: '是否创业', feature: 'maps.firstPrinciples' });
    const ids = fp.fundamentals.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => /^F\d+$/.test(id))).toBe(true);
    // First valid 'F2' and 'F1' keep their ids; the invalid 'x' and the second 'F2' get unused numbers.
    expect(ids[0]).toBe('F2');
    expect(ids[3]).toBe('F1');
    expect(ids).toEqual(['F2', 'F3', 'F4', 'F1']);
    expect(fp.fundamentals.map((f) => f.truth)).toEqual(['事实甲', '事实乙', '事实丙', '事实丁']);
  });
});

describe('decision-calc: option matching and pick consistency', () => {
  const named = (name: string) => ({ name });

  it('prefers an exact name match over a containing option', () => {
    const options = [named('辞职创业'), named('创业'), named('留在原公司')];
    expect(matchOption(options, '创业')?.name).toBe('创业');
  });

  it('matches a partial name when exactly one option contains it', () => {
    const options = [named('辞职创业'), named('创业'), named('留在原公司')];
    expect(matchOption(options, '留在')?.name).toBe('留在原公司');
  });

  it('returns undefined when a partial name matches more than one option', () => {
    const options = [named('A公司'), named('B公司')];
    expect(matchOption(options, '公司')).toBeUndefined();
  });

  const base = (o: Partial<OptionInput> & { name: string }): OptionInput => ({
    prior: { referenceClass: '同类', rate: 0.5, source: '测试' },
    evidence: [], success: 0, middle: 0, failure: 0, middleShare: 0.5, cost: 0, maxLoss: 0, reversible: true, signalMonths: 1,
    ...o,
  });
  const options: OptionInput[] = [
    base({ name: '辞职创业', prior: { referenceClass: '创业', rate: 0.2, source: '测试' }, success: 100, failure: -50, cost: 10, maxLoss: 60, reversible: false, signalMonths: 6 }),
    base({ name: '创业', prior: { referenceClass: '创业', rate: 0.3, source: '测试' }, success: 200, failure: -20, cost: 5, maxLoss: 25, reversible: false, signalMonths: 3 }),
    base({ name: '留在原公司', prior: { referenceClass: '在职', rate: 0.9, source: '测试' }, success: 30, middle: 20, failure: 10, cost: 0, maxLoss: 0, reversible: true, signalMonths: 0 }),
  ];

  it('is consistent when the answer picks the computed best option', () => {
    const r = computeDecision({ unit: '万元', tolerance: null, options, pick: '创业' });
    expect(r.best).toBe('创业');
    expect(r.consistent).toBe(true);
    expect(r.pick).toBe('创业');
  });

  it('gives finite expected value and fail outcome when success is null and cost is text', () => {
    const odd = [base({ name: '怪选项', prior: null, guess: undefined, success: null as any, failure: null as any, middle: null as any, cost: '3万' as any, maxLoss: null as any })];
    const r = computeDecision({ unit: '万元', tolerance: null, options: odd, pick: '' });
    const [o] = r.options;
    expect(Number.isFinite(o.ev)).toBe(true);
    expect(Number.isFinite(o.ifFails)).toBe(true);
    expect(Number.isNaN(o.ev)).toBe(false);
  });
});

describe('training: asymmetricOptions threshold', () => {
  it('excludes an option whose upside is 2.96 times its maximum loss', () => {
    expect(asymmetricOptions([{ name: '甲', payoff: { upsideBasis: '测试依据', upside: 2960, maxLoss: 1000 } }])).toEqual([]);
  });

  it('includes an option whose upside is exactly 3 times its maximum loss, with ratio 3', () => {
    expect(asymmetricOptions([{ name: '乙', payoff: { upsideBasis: '测试依据', upside: 3000, maxLoss: 1000 } }])).toEqual([{ name: '乙', ratio: 3 }]);
  });
});

describe('opposing-case: basis citations', () => {
  it('drops a point citing an entry that does not exist, keeps one citing an existing entry and one citing the person', async () => {
    const calc = computeDecision({
      unit: '万元', tolerance: null, pick: '',
      options: [
        { name: '买房', prior: { referenceClass: '买房', rate: 0.6, source: '测试' }, evidence: [], success: 50, middle: 0, failure: -30, middleShare: 0.5, cost: 0, maxLoss: 30, reversible: false, signalMonths: 12 },
        { name: '租房', prior: { referenceClass: '租房', rate: 0.9, source: '测试' }, evidence: [], success: 10, middle: 5, failure: 2, middleShare: 0.5, cost: 0, maxLoss: 0, reversible: true, signalMonths: 1 },
      ],
    });
    const generate = vi.fn(async () => wrap({
      points: [
        { point: '租房的灵活性更有价值', basis: '[9]' },
        { point: '租房的月成本更低', basis: '[2]' },
        { point: '提问者的积蓄不足以覆盖首付', basis: '用户自述：存款 10 万' },
      ],
    }));
    const ai = { generate } as any;
    const result = await opposingCase(ai, { feature: 'chat', question: '要不要买房', said: '我存款 10 万', evidence: ['证据一', '证据二'], calc });
    expect(result.case).not.toBeNull();
    expect(result.case!.option).toBe('租房');
    const points = result.case!.points.map((p) => p.point);
    expect(points).not.toContain('租房的灵活性更有价值');
    expect(points).toContain('租房的月成本更低');
    expect(points).toContain('提问者的积蓄不足以覆盖首付');
    expect(points).toHaveLength(2);
  });
});

describe('beliefs POST probability round trip', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_review_beliefs' }); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('returns exactly 0.7 after saving probability 0.7', async () => {
    const created = await t.call('POST', '/api/beliefs', { statement: '概率回读测试', probability: 0.7 });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const got = await t.call('GET', `/api/beliefs/${id}`);
    expect(got.status).toBe(200);
    expect(got.body.belief.probability).toBe(0.7);
  });
});

// Probe (2026-11-14): DELETE /api/health/metrics checked `day` by shape only, so 2026-02-30 reached Postgres → 500.
describe('health metric delete validates calendar dates', () => {
  it('refuses an impossible day with a Chinese 400 and accepts a real one', async () => {
    const { setupTestApp } = await import('./helpers.js');
    const t = await setupTestApp({ prefix: 'sunos_test_review_health' });
    try {
      const bad = await t.call('DELETE', '/api/health/metrics?metric=steps&day=2026-02-30&source=x');
      expect(bad.status).toBe(400);
      expect(bad.raw).toContain('有效的日历日期');
      const ok = await t.call('DELETE', '/api/health/metrics?metric=steps&day=2026-02-28&source=x');
      expect(ok.status).toBe(200);
    } finally { await t.close(); }
  });
});
