import { describe, expect, it } from 'vitest';
import { FactSheet } from '../../apps/server/src/domains/invest/facts.js';
import { privatize } from '../../apps/server/src/domains/invest/portfolio/analyze.js';
import { factorShock } from '../../apps/server/src/domains/invest/quant/portfolio.js';

function sheet() {
  const s = new FactSheet('我的组合');
  s.add('组合', '市值', 500000, 'money', 'calc', '2026-10-23', { ccy: 'USD' });
  s.add('组合', 'AAPL 权重', 0.4, 'pct', 'calc', '2026-10-23');
  s.add('组合', 'O 占比', 0.2, 'pct', 'calc', '2026-10-23');
  s.add('指标', 'OBV 动量', 1.5, 'ratio', 'calc', '2026-10-23');
  s.add('指标', 'ROE 水平', 0.15, 'pct', 'calc', '2026-10-23');
  s.miss('组合', 'AAPL 股息', '没有分红数据');
  return s;
}

describe('privatize()', () => {
  it('weightsOnly drops money-unit facts', () => {
    const { sheet: out } = privatize(sheet(), ['AAPL', 'O'], { weightsOnly: true, hideTickers: false });
    expect(out.facts.some((f) => f.unit === 'money')).toBe(false);
    expect(out.facts.length).toBe(4);
    const kept = privatize(sheet(), ['AAPL', 'O'], { weightsOnly: false, hideTickers: false }).sheet;
    expect(kept.facts.some((f) => f.unit === 'money')).toBe(true);
  });

  it('hideTickers replaces whole symbols only', () => {
    const { sheet: out, labels } = privatize(sheet(), ['AAPL', 'O'], { weightsOnly: false, hideTickers: true });
    const labelsOut = out.facts.map((f) => f.label);
    expect(labelsOut).toContain('持仓A 权重');
    expect(labelsOut).toContain('持仓B 占比');
    expect(labelsOut).toContain('OBV 动量');
    expect(labelsOut).toContain('ROE 水平');
    expect(out.subject).toBe('我的组合');
    expect(labels).toEqual({ AAPL: '持仓A', O: '持仓B' });
    expect(out.missing[0].label).toBe('持仓A 股息');
  });

  it('keeps labels when hideTickers is off', () => {
    const { sheet: out, subject } = (() => { const r = privatize(sheet(), ['AAPL', 'O'], { weightsOnly: false, hideTickers: false }); return { sheet: r.sheet, subject: r.sheet.subject }; })();
    expect(out.facts.map((f) => f.label)).toContain('O 占比');
    expect(subject).toBe('我的组合');
  });

  it('reveal() maps labels back to tickers', () => {
    const { reveal } = privatize(sheet(), ['AAPL', 'O'], { weightsOnly: false, hideTickers: true });
    expect(reveal('持仓A 权重高于持仓B 占比')).toBe('AAPL 权重高于O 占比');
  });
});

describe('factorShock()', () => {
  it('stock with beta 1.2 and weight 0.5 under equity -20% contributes -12%', () => {
    const r = factorShock([{ weight: 0.5, assetClass: 'stock', currency: 'USD', beta: 1.2 }], { equity: -0.2 }, 'USD');
    expect(r.impact).toBeCloseTo(-0.12, 10);
    expect(r.perPosition[0]).toBeCloseTo(-0.12, 10);
  });

  it('bond with duration 7 and rates +1% contributes -7% times weight', () => {
    const r = factorShock([{ weight: 0.4, assetClass: 'bond', currency: 'USD', duration: 7 }], { rates: 0.01 }, 'USD');
    expect(r.impact).toBeCloseTo(-0.07 * 0.4, 10);
  });

  it('foreign-currency holding takes the fx shock', () => {
    const r = factorShock([{ weight: 0.2, assetClass: 'stock', currency: 'EUR', beta: 1 }], { equity: 0, fx: -0.05 }, 'USD');
    expect(r.impact).toBeCloseTo(-0.01, 10);
  });

  it('cash gets no shock at all', () => {
    const r = factorShock([{ weight: 0.1, assetClass: 'cash', currency: 'USD' }], { equity: -0.2, rates: 0.01, fx: -0.05, crypto: -0.5, commodities: -0.1 }, 'USD');
    expect(r.impact).toBe(0);
    expect(r.perPosition).toEqual([0]);
  });

  it('a holding with no weight contributes nothing', () => {
    const r = factorShock([{ weight: null, assetClass: 'stock', currency: 'USD', beta: 2 }], { equity: -0.5 }, 'USD');
    expect(r.impact).toBe(0);
  });
});
