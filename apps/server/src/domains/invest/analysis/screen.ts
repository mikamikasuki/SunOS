/** Watchlist screener: compute each symbol's facts and test user-written conditions against them. */
import { analyzeAsset } from './asset.js';
import { InvestData } from '../data.js';
import { FactSheet, format } from '../facts.js';
import { findFact } from '../theses.js';

export interface Filter { label: string; op: '<' | '>' | '<=' | '>='; value: number; pct: boolean }

export function parseFilters(text: string): Filter[] {
  return text.split(/[;\n；]+/).map((f) => f.trim()).filter(Boolean).map((f) => {
    const m = f.match(/^(.+?)\s*(<=|>=|<|>)\s*(-?\d+(?:\.\d+)?)\s*(%?)$/);
    if (!m) throw new Error(`看不懂筛选条件「${f}」，格式是「指标 运算符 数值」，例如「RSI(14) < 35」`);
    return { label: m[1].trim(), op: m[2] as Filter['op'], value: Number(m[3]), pct: m[4] === '%' };
  });
}

export async function screen(data: InvestData, symbols: string[], filters: Filter[], shareRatios?: Record<string, number>) {
  const sheet = new FactSheet('观察列表筛选');
  const results: { symbol: string; pass: boolean; checks: { label: string; display: string | null; ok: boolean | null }[]; error?: string }[] = [];
  for (const s of symbols.slice(0, 25)) {
    try {
      const a = await analyzeAsset(data, s, { sections: ['snapshot', 'technical', 'valuation', 'fundamentals'], shareRatios });
      let pass = true;
      const checks = filters.map((f) => {
        const fact = findFact(a.sheet.facts, f.label);
        if (!fact) { pass = false; return { label: f.label, display: null, ok: null }; }
        const target = (fact.unit === 'pct' || fact.unit === 'pp') && (f.pct || Math.abs(f.value) > 1.5) ? f.value / 100 : f.value;
        const ok = f.op === '<' ? fact.value < target : f.op === '>' ? fact.value > target : f.op === '<=' ? fact.value <= target : fact.value >= target;
        if (!ok) pass = false;
        sheet.add('screen', `${a.asset.symbol}·${fact.label}`, fact.value, fact.unit, fact.source, fact.asOf, { ccy: fact.ccy });
        return { label: fact.label, display: format(fact), ok };
      });
      const priceFailure = a.sheet.missing.find((item) => item.section === 'snapshot' && item.label === '行情');
      const error = checks.some((check) => check.ok === null) && priceFailure ? priceFailure.reason : undefined;
      if (error) sheet.miss('screen', `${a.asset.symbol} 行情`, error);
      results.push({ symbol: a.asset.symbol, pass, checks, ...(error ? { error } : {}) });
    } catch (e) { results.push({ symbol: s, pass: false, checks: [], error: (e as Error).message }); }
  }
  return { results, sheet };
}
