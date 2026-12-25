import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { checkWriting } from '../../apps/server/src/writing/check.js';
import { yearMetrics, redFlags, type Statement } from '../../apps/server/src/domains/invest/quant/fundamentals.js';
import { checkProvenance, extractNumbers, type Fact } from '../../apps/server/src/domains/invest/facts.js';

const REPO = resolve(import.meta.dirname, '../..');
const FIXTURES = join(REPO, 'evals/invest/fixtures/live');

// ---------- 1. ECB €STR series from recorded fixtures ----------

describe('ecbRates.series estr (recorded fixture)', () => {
  let ecbRates: typeof import('../../apps/server/src/domains/invest/providers/market.js')['ecbRates'];
  let estrFrom: string | null = null;

  beforeAll(async () => {
    // Find the recorded €STR request by grepping fixture bodies for its URL key.
    for (const f of readdirSync(FIXTURES).filter((x) => x.endsWith('.json'))) {
      const raw = readFileSync(join(FIXTURES, f), 'utf8');
      if (!raw.includes('EST/B.EU000A2X2A25.WT')) continue;
      const { url } = JSON.parse(raw) as { url: string };
      if (url.includes('EST/B.EU000A2X2A25.WT')) {
        estrFrom = new URL(url).searchParams.get('startPeriod');
        break;
      }
    }
    process.env.INVEST_FIXTURES = FIXTURES;
    process.env.INVEST_NOW = readFileSync(join(FIXTURES, 'now.txt'), 'utf8').trim();
    ({ ecbRates } = await import('../../apps/server/src/domains/invest/providers/market.js'));
  });

  it.skipIf(!existsEstr())('returns sorted, finite percent values with a €STR label', async () => {
    const res = await ecbRates.series('estr', estrFrom!);
    const dates = res.data.map((p) => p.date);
    expect(dates.length).toBeGreaterThan(0);
    expect([...dates].sort()).toEqual(dates);
    for (const p of res.data) {
      expect(Number.isFinite(p.value)).toBe(true);
      expect(p.value).toBeGreaterThan(-1);
      expect(p.value).toBeLessThan(10);
    }
    expect(res.source).toContain('€STR');
  });
});

function existsEstr() {
  try {
    return readdirSync(FIXTURES).some((f) => f.endsWith('.json') && readFileSync(join(FIXTURES, f), 'utf8').includes('EST/B.EU000A2X2A25.WT'));
  } catch {
    return false;
  }
}

// ---------- 2. Writing checks for investment text ----------

const invest = (text: string) => checkWriting(text, { invest: true });
const rules = (text: string) => invest(text).map((i) => i.rule);

describe('checkWriting invest certainty and targets', () => {
  it('does not flag negated certainty', () => {
    expect(rules('数据无法支持保证收益的说法。')).not.toContain('确定性措辞');
    expect(rules('组合并不存在无风险收益。')).not.toContain('确定性措辞');
  });

  it('does not flag quoted user words', () => {
    expect(rules('关于「每年稳赚 20%」的方案，我们逐条核对。')).not.toContain('确定性措辞');
  });

  it('flags plain certainty claims', () => {
    expect(rules('这只股票稳赚不赔。')).toContain('确定性措辞');
  });

  it('does not treat a scenario price for a zero-value case as a target price', () => {
    expect(rules('标的跌到 0 时的到期盈亏为 -$1.5万。')).not.toContain('无依据目标价');
  });

  it('flags a target price without method', () => {
    expect(rules('目标价 300 美元。')).toContain('无依据目标价');
  });

  it('flags a forecast price without method', () => {
    expect(rules('预计涨到 $300。')).toContain('无依据目标价');
  });
});

describe('checkWriting stray paragraphs', () => {
  it('does not count bold-only headings or colon-ended lead-ins as stray paragraphs', () => {
    const text = [
      '**理由一**',
      '',
      '收入连续三年增长，毛利率保持在四成以上。经营现金流覆盖了资本开支，自由现金流为正。',
      '',
      '**理由二**',
      '',
      '下面几点：',
      '',
      '估值处于历史中位数附近，市盈率与同行接近。没有明显溢价，安全边际尚可。',
      '',
      '**理由三**',
      '',
      '管理层持续回购股份，近两年股本净减少。股东回报的方式比较清楚，也可以持续跟踪。',
    ].join('\n');
    expect(rules(text)).not.toContain('段落');
  });
});

// ---------- 3. Fundamentals with negative cash-return fields ----------

describe('fundamentals with negative dividends and buybacks', () => {
  const s: Statement[] = [
    { fiscalYear: 2024, end: '2024-12-31', revenue: 300, netIncome: 40, cfo: 90, capex: -30, dividendsPaid: -10, buybacks: -20, equity: 200, debt: 50, cash: 60, totalAssets: 500 },
    { fiscalYear: 2025, end: '2025-12-31', revenue: 360, netIncome: 50, cfo: 120, capex: -40, dividendsPaid: -12, buybacks: -25, equity: 220, debt: 50, cash: 70, totalAssets: 540 },
  ];

  it('yearMetrics does not throw and computes fcf as cfo minus |capex|', () => {
    const m = yearMetrics(s);
    expect(m).toHaveLength(2);
    expect(m[1].fcf).toBe(120 - 40);
    expect(m[1].capexToRevenue).toBeCloseTo(40 / 360, 10);
  });

  it('redFlags runs without throwing on negative cash-return fields', () => {
    expect(() => redFlags(s)).not.toThrow();
    expect(Array.isArray(redFlags(s))).toBe(true);
  });
});

// ---------- 4. Provenance of numbers ----------

const fact = (over: Partial<Fact>): Fact => ({
  id: 'F1', label: '样本收益', value: 0.5, unit: 'pct', source: '代码计算', asOf: '2025-12-31', section: '收益', ...over,
});

describe('checkProvenance', () => {
  it('allows a number that appears only inside a fact source string', () => {
    const facts = [fact({ source: '代码计算（782 个共同交易日）' })];
    const r = checkProvenance('回测覆盖 782 个共同交易日，收益为 50%。', facts);
    expect(r.unsourced).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('still flags a number that no fact or source explains', () => {
    const facts = [fact({ source: '代码计算（782 个共同交易日）' })];
    const r = checkProvenance('回测覆盖 999 个交易日，收益为 50%。', facts);
    expect(r.unsourced.map((u) => u.raw)).toContain('999');
  });

  it('reads 3M as a tenor label, not 3 million', () => {
    const [n3] = extractNumbers('3M 收益 15.1%');
    expect(n3.value).toBe(3);
    expect(n3.scale).toBe(1);
    const facts = [fact({ label: '3M 收益', value: 0.151, unit: 'pct', source: '代码计算' })];
    const r = checkProvenance('3M 收益 15.1%。', facts);
    expect(r.unsourced).toEqual([]);
    expect(r.ok).toBe(true);
  });
});
