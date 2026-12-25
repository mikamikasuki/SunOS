import { describe, expect, it } from 'vitest';
import { FactSheet, checkProvenance, extractNumbers, format, money, type Fact } from '../../apps/server/src/domains/invest/facts.js';

const fact = (over: Partial<Fact> & Pick<Fact, 'value' | 'unit'>): Fact => ({
  id: 'F1', label: '指标', source: 'test', asOf: '2026-10-23', section: '收益', ...over,
});

const facts: Fact[] = [
  fact({ id: 'F1', label: '年化收益', value: 0.123, unit: 'pct' }),
  fact({ id: 'F2', label: '市值', value: 391035000000, unit: 'money', ccy: 'USD' }),
  fact({ id: 'F3', label: '收盘价', value: 231.56, unit: 'price', ccy: 'USD' }),
];

describe('format()', () => {
  it('pct: one decimal, two below 10%', () => {
    expect(format({ value: 0.123, unit: 'pct' })).toBe('12.3%');
    expect(format({ value: 0.0012, unit: 'pct' })).toBe('0.12%');
    expect(format({ value: 0, unit: 'pct' })).toBe('0%');
  });
  it('pp: percentage points', () => {
    expect(format({ value: 0.25, unit: 'pp' })).toBe('25 个百分点');
  });
  it('money: 万 / 亿 / 万亿 with currency symbols', () => {
    expect(format({ value: 12345, unit: 'money', ccy: 'USD' })).toBe('$1.2万');
    expect(format({ value: 391000000000, unit: 'money', ccy: 'USD' })).toBe('$3910亿');
    expect(format({ value: 3.1e12, unit: 'money', ccy: 'USD' })).toBe('$3.1万亿');
    expect(format({ value: 50000000, unit: 'money', ccy: 'CNY' })).toBe('¥5000万');
    expect(format({ value: -20000, unit: 'money', ccy: 'USD' })).toBe('-$2万');
    expect(format({ value: 1234.5, unit: 'money', ccy: 'USD' })).toBe('$1234.5');
    expect(money(1500, 'HKD')).toBe('HK$1500');
  });
  it('price: precision depends on magnitude', () => {
    expect(format({ value: 231.56, unit: 'price', ccy: 'USD' })).toBe('$231.56');
    expect(format({ value: 1500, unit: 'price' })).toBe('$1500');
    expect(format({ value: 0.5, unit: 'price' })).toBe('$0.5');
    expect(format({ value: 380, unit: 'price', ccy: 'HKD' })).toBe('HKD 380');
  });
  it('x, ratio, count, days, years, bp, shares', () => {
    expect(format({ value: 40, unit: 'x' })).toBe('40 倍');
    expect(format({ value: 1.2345, unit: 'ratio' })).toBe('1.23');
    expect(format({ value: 3.4, unit: 'count' })).toBe('3');
    expect(format({ value: 10, unit: 'days' })).toBe('10 天');
    expect(format({ value: 2.5, unit: 'years' })).toBe('2.5 年');
    expect(format({ value: 25, unit: 'bp' })).toBe('25 个基点');
    expect(format({ value: 150000000, unit: 'shares' })).toBe('1.5亿股');
    expect(format({ value: 25000, unit: 'shares' })).toBe('2.5万股');
    expect(format({ value: 500, unit: 'shares' })).toBe('500股');
  });
});

describe('extractNumbers()', () => {
  it('reads scale words and percent signs', () => {
    const [pct] = extractNumbers('收益 12.3%');
    expect(pct.value).toBe(12.3);
    expect(pct.pct).toBe(true);
    const [yi] = extractNumbers('市值 3910.4亿美元');
    expect(yi.value * yi.scale).toBe(391040000000);
  });
  it('does not treat a tenor such as 3M as 3 million', () => {
    const [n] = extractNumbers('3M 收益');
    expect(n.value).toBe(3);
    expect(n.scale).toBe(1);
  });
  it('reads a dollar-prefixed price', () => {
    const [n] = extractNumbers('收盘 $231.56');
    expect(n.value).toBe(231.56);
    expect(n.raw.startsWith('$')).toBe(true);
  });
});

describe('checkProvenance()', () => {
  it('passes a text citing facts in several renderings', () => {
    const r = checkProvenance('年化收益 12.3%，同一指标写成 0.123 也一样。市值约 3910.4亿美元，收盘 $231.56。', facts);
    expect(r.unsourced).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('flags fabricated numbers', () => {
    const r = checkProvenance('PE 40 倍，目标价 300 美元。', facts);
    expect(r.ok).toBe(false);
    expect(r.unsourced.map((u) => u.raw)).toEqual(['40倍', '300']);
  });

  it('exempts years and dates', () => {
    const r = checkProvenance('2025 年数据，发布于 2026-10-23，并于 10月23日复核。', facts);
    expect(r.unsourced).toEqual([]);
    expect(r.exempted).toBeGreaterThan(0);
  });

  it('exempts list markers at the start of a line', () => {
    const r = checkProvenance('1. 收入结构稳定\n2. 估值偏高', []);
    expect(r.unsourced).toEqual([]);
  });

  it('exempts counts of things', () => {
    expect(checkProvenance('主要有 3 个风险', []).unsourced).toEqual([]);
  });

  it('exempts indicator windows and parameters', () => {
    expect(checkProvenance('股价在 50 日均线之上，RSI(14) 未超买。', []).unsourced).toEqual([]);
  });

  it('exempts tenor labels', () => {
    expect(checkProvenance('1Y 收益与 3M 波动都偏低', []).unsourced).toEqual([]);
  });

  it('accepts numbers that appear inside a fact label', () => {
    const f = fact({ id: 'F9', label: '滚动 90 期均值', value: 0.5, unit: 'ratio' });
    expect(checkProvenance('滚动 90 期均值仍在上升', [f]).unsourced).toEqual([]);
  });

  it('accepts a threshold fact with a matching value', () => {
    const f = fact({ id: 'F8', label: 'RSI 超买阈值', value: 70, unit: 'score' });
    expect(checkProvenance('RSI 高于 70 为超买', [f]).ok).toBe(true);
  });

  it('a 3M label is not matched by a 3 million fact', () => {
    const f = fact({ id: 'F7', label: '市值', value: 3000000, unit: 'money', ccy: 'USD' });
    expect(checkProvenance('3M 收益为正', [f]).ok).toBe(true);
    expect(checkProvenance('市值约 3 百万', [f]).ok).toBe(true);
    expect(checkProvenance('市值约 3 亿', [f]).ok).toBe(false);
  });
});

describe('FactSheet', () => {
  const build = () => {
    const s = new FactSheet('AAPL');
    s.add('收益', '年化收益', 0.123, 'pct', 'hist', '2026-10-23');
    s.add('估值', '收盘价', 231.56, 'price', 'mkt', '2026-10-23', { ccy: 'USD', stale: true });
    s.add('估值', '市盈率', null, 'x', 'calc', '2026-10-23');
    s.miss('估值', '远期市盈率', '没有分析师预期数据');
    return s;
  };

  it('ignores null and NaN values, recording them as missing', () => {
    const s = build();
    expect(s.facts.map((f) => f.label)).toEqual(['年化收益', '收盘价']);
    expect(s.missing.map((m) => m.label)).toEqual(['市盈率', '远期市盈率']);
  });

  it('round-trips through toJSON and fromJSON', () => {
    const s = build();
    const copy = FactSheet.fromJSON(JSON.parse(JSON.stringify(s.toJSON())));
    expect(copy.subject).toBe('AAPL');
    expect(copy.facts).toEqual(s.facts);
    expect(copy.missing).toEqual(s.missing);
    expect(JSON.parse(JSON.stringify(s.toJSON())).facts[0].display).toBe('12.3%');
    const added = copy.add('收益', '新指标', 1, 'count', 'x', '2026-10-23');
    expect(added!.id).toBe('F3');
  });

  it('prefixed() labels every fact and missing item', () => {
    const p = build().prefixed('对比');
    expect(p.facts.map((f) => f.label)).toEqual(['对比·年化收益', '对比·收盘价']);
    expect(p.missing.every((m) => m.label.startsWith('对比·'))).toBe(true);
    expect(p.facts[1].stale).toBe(true);
  });

  it('toPrompt lists facts with ids and the missing items', () => {
    const text = build().toPrompt();
    expect(text).toContain('F1 | 收益 | 年化收益 | 12.3% | hist | 2026-10-23');
    expect(text).toContain('收盘价 | $231.56');
    expect(text).toContain('可能过期');
    expect(text).toContain('缺失的数据');
    expect(text).toContain('估值·远期市盈率：没有分析师预期数据');
  });

  it('toPrompt restricts to requested sections', () => {
    const text = build().toPrompt(['收益']);
    expect(text).toContain('年化收益');
    expect(text).not.toContain('收盘价');
  });
});
