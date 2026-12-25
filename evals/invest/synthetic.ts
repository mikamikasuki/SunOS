/**
 * Synthetic evaluation data for fictional companies. Everything here is generated deterministically and labelled
 * synthetic wherever it appears; it never stands in for a real issuer. SEC-shaped responses are written as replay
 * fixtures; prices and option chains are inserted as user-imported data in the throwaway evaluation database.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureName } from '../../apps/server/src/domains/invest/providers/http.js';
import { bsm } from '../../apps/server/src/domains/invest/quant/options.js';
import { gaussian, rng } from '../../apps/server/src/domains/invest/quant/stats.js';

export const syntheticTickers = ['NOVA', 'FORG', 'DRFT', 'MINE', 'CLDX', 'SAAS', 'EURO1'];

interface Co { ticker: string; cik: string; name: string; sic: string; years: Record<string, number>[]; shares: number[]; earnDates?: string[] }

const Y = [2021, 2022, 2023, 2024, 2025];

/** Annual statement rows (USD) designed to exercise specific checks. */
function companies(): Co[] {
  const nova = Y.map((y, i) => {
    const rev = [800, 1120, 1500, 1950, 2450][i] * 1e6, gm = 0.78, om = [0.08, 0.12, 0.16, 0.19, 0.22][i];
    const op = rev * om, ni = op * 0.82, sbc = rev * 0.13, da = rev * 0.04, capex = rev * 0.04;
    return { revenue: rev, costOfRevenue: rev * (1 - gm), grossProfit: rev * gm, operatingIncome: op, netIncome: ni, pretaxIncome: op * 1.02, taxExpense: op * 0.2, interestExpense: 25e6, da, sbc, cfo: ni + sbc + da, capex,
      totalAssets: 4e9 + i * 0.8e9, totalLiabilities: 1.6e9 + i * 0.2e9, equity: 2.4e9 + i * 0.6e9, currentAssets: 3e9 + i * 0.5e9, currentLiabilities: 0.9e9 + i * 0.1e9, cash: 2.2e9 + i * 0.4e9, receivables: rev * 0.14, inventory: 0, goodwill: 0.3e9, retainedEarnings: 0.2e9 + i * 0.4e9, debt: 0.5e9 };
  });
  const forg = Y.map((y, i) => {
    const rev = 6e9 * 1.03 ** i, op = rev * 0.12, ni = rev * 0.08, da = rev * 0.05, capex = rev * 0.045;
    return { revenue: rev, costOfRevenue: rev * 0.7, grossProfit: rev * 0.3, operatingIncome: op, netIncome: ni, pretaxIncome: ni / 0.78, taxExpense: ni / 0.78 * 0.22, interestExpense: 200e6, da, sbc: rev * 0.005, cfo: ni + da + rev * 0.01, capex,
      totalAssets: 12e9, totalLiabilities: 7.5e9, equity: 4.5e9, currentAssets: 3.2e9, currentLiabilities: 2.1e9, cash: 0.6e9, receivables: rev * 0.15, inventory: rev * 0.12, goodwill: 1.5e9, retainedEarnings: 3e9 + i * 0.2e9, debt: 4e9, buybacks: 300e6 };
  });
  const drft = Y.map((y, i) => {
    const rev = 3e9 * 1.03 ** i, om = [0.06, 0.055, 0.045, 0.03, 0.015][i];
    const op = rev * om, ni = op * 0.55;
    return { revenue: rev, costOfRevenue: rev * 0.66, grossProfit: rev * 0.34, operatingIncome: op, netIncome: ni, pretaxIncome: ni / 0.75, taxExpense: ni / 0.75 * 0.25, interestExpense: [70, 80, 95, 110, 120][i] * 1e6, da: rev * 0.03, sbc: rev * 0.01,
      cfo: [180, 150, 90, 20, -60][i] * 1e6, capex: rev * 0.05, totalAssets: 5e9 + i * 0.3e9, totalLiabilities: 3.6e9 + i * 0.35e9, equity: 1.4e9 - i * 0.05e9, currentAssets: 1.5e9 + i * 0.15e9, currentLiabilities: 1.6e9 + i * 0.2e9,
      cash: 0.3e9 - i * 0.04e9, receivables: 0.25e9 * 1.3 ** i, inventory: 0.4e9 * 1.35 ** i, goodwill: 2.4e9 + i * 0.1e9, retainedEarnings: 0.6e9, debt: 1.8e9 + i * 0.25e9 };
  });
  const mine = Y.map((y, i) => {
    const rev = [2.1, 3.4, 2.6, 2.9, 1.9][i] * 1e9, op = rev * [0.18, 0.31, 0.12, 0.15, -0.09][i];
    return { revenue: rev, costOfRevenue: rev * 0.6, grossProfit: rev * 0.4, operatingIncome: op, netIncome: op * 0.7, pretaxIncome: op * 0.95, taxExpense: Math.max(0, op * 0.25), interestExpense: 90e6, da: rev * 0.12, sbc: rev * 0.004,
      cfo: op * 0.7 + rev * 0.12, capex: rev * 0.22, totalAssets: 9e9, totalLiabilities: 4.2e9, equity: 4.8e9, currentAssets: 1.8e9, currentLiabilities: 1.1e9, cash: 0.7e9, receivables: rev * 0.1, inventory: rev * 0.15, goodwill: 0, retainedEarnings: 2e9, debt: 2.5e9 };
  });
  const peer = (scale: number, om: number) => Y.map((y, i) => {
    const rev = scale * 1.25 ** i, op = rev * om, ni = op * 0.8;
    return { revenue: rev, costOfRevenue: rev * 0.25, grossProfit: rev * 0.75, operatingIncome: op, netIncome: ni, pretaxIncome: op, taxExpense: op * 0.2, interestExpense: 10e6, da: rev * 0.03, sbc: rev * 0.1, cfo: ni + rev * 0.13, capex: rev * 0.03,
      totalAssets: rev * 2, totalLiabilities: rev * 0.8, equity: rev * 1.2, currentAssets: rev * 1.2, currentLiabilities: rev * 0.5, cash: rev * 0.8, receivables: rev * 0.15, inventory: 0, goodwill: rev * 0.1, retainedEarnings: rev * 0.3, debt: rev * 0.2 };
  });
  return [
    { ticker: 'NOVA', cik: '9900000001', name: 'Nova Cloud Systems（合成评测公司）', sic: 'Services-Prepackaged Software', years: nova, shares: [300, 304, 309, 313, 318].map((x) => x * 1e6) },
    { ticker: 'FORG', cik: '9900000002', name: 'Forge Industrial（合成评测公司）', sic: 'General Industrial Machinery & Equipment', years: forg, shares: [500, 492, 485, 477, 470].map((x) => x * 1e6) },
    { ticker: 'DRFT', cik: '9900000003', name: 'Drift Retail（合成评测公司）', sic: 'Retail-Variety Stores', years: drft, shares: [200, 212, 225, 238, 252].map((x) => x * 1e6) },
    { ticker: 'MINE', cik: '9900000004', name: 'Mineral Ridge（合成评测公司）', sic: 'Metal Mining', years: mine, shares: [400, 400, 401, 402, 402].map((x) => x * 1e6) },
    { ticker: 'CLDX', cik: '9900000005', name: 'Cloudex（合成评测公司）', sic: 'Services-Prepackaged Software', years: peer(1.2e9, 0.2), shares: [250, 252, 254, 256, 258].map((x) => x * 1e6) },
    { ticker: 'SAAS', cik: '9900000006', name: 'SaaSly（合成评测公司）', sic: 'Services-Prepackaged Software', years: peer(0.6e9, 0.1), shares: [150, 153, 156, 159, 162].map((x) => x * 1e6) },
  ];
}

const tagOf: Record<string, string> = {
  revenue: 'RevenueFromContractWithCustomerExcludingAssessedTax', costOfRevenue: 'CostOfRevenue', grossProfit: 'GrossProfit', operatingIncome: 'OperatingIncomeLoss', netIncome: 'NetIncomeLoss',
  pretaxIncome: 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', taxExpense: 'IncomeTaxExpenseBenefit', interestExpense: 'InterestExpense', da: 'DepreciationDepletionAndAmortization',
  sbc: 'ShareBasedCompensation', cfo: 'NetCashProvidedByUsedInOperatingActivities', capex: 'PaymentsToAcquirePropertyPlantAndEquipment', buybacks: 'PaymentsForRepurchaseOfCommonStock',
  totalAssets: 'Assets', totalLiabilities: 'Liabilities', equity: 'StockholdersEquity', currentAssets: 'AssetsCurrent', currentLiabilities: 'LiabilitiesCurrent', cash: 'CashAndCashEquivalentsAtCarryingValue',
  receivables: 'AccountsReceivableNetCurrent', inventory: 'InventoryNet', goodwill: 'Goodwill', retainedEarnings: 'RetainedEarningsAccumulatedDeficit', debt: 'LongTermDebt',
};
const instantFields = new Set(['totalAssets', 'totalLiabilities', 'equity', 'currentAssets', 'currentLiabilities', 'cash', 'receivables', 'inventory', 'goodwill', 'retainedEarnings', 'debt']);

function companyFacts(c: Co, asOf: string) {
  const gaap: Record<string, { units: Record<string, any[]> }> = {};
  const put = (tag: string, unit: string, f: any) => { (gaap[tag] ??= { units: {} }).units[unit] ??= []; gaap[tag].units[unit].push(f); };
  c.years.forEach((row, i) => {
    const y = Y[i], filed = `${y + 1}-02-20`;
    for (const [k, v] of Object.entries(row)) {
      if (!tagOf[k] || !Number.isFinite(v)) continue;
      put(tagOf[k], 'USD', instantFields.has(k) ? { end: `${y}-12-31`, val: Math.round(v), form: '10-K', filed, fp: 'FY', fy: y } : { start: `${y}-01-01`, end: `${y}-12-31`, val: Math.round(v), form: '10-K', filed, fp: 'FY', fy: y });
      // Quarterly flows for the last two years (Q1–Q3; Q4 comes with the 10-K).
      if (!instantFields.has(k) && i >= Y.length - 2) for (const [q, s, e] of [[1, '01-01', '03-31'], [2, '04-01', '06-30'], [3, '07-01', '09-30']] as const) put(tagOf[k], 'USD', { start: `${y}-${s}`, end: `${y}-${e}`, val: Math.round((v / 4) * (0.94 + 0.04 * q)), form: '10-Q', filed: `${y}-${e.slice(0, 2) === '03' ? '05' : e.slice(0, 2) === '06' ? '08' : '11'}-05`, fp: `Q${q}`, fy: y });
    }
    put('WeightedAverageNumberOfDilutedSharesOutstanding', 'shares', { start: `${y}-01-01`, end: `${y}-12-31`, val: c.shares[i], form: '10-K', filed, fp: 'FY', fy: y });
  });
  // The current year's quarters already reported by the evaluation date (filed about five weeks after quarter end).
  const cy = Number(asOf.slice(0, 4));
  const lastRow = c.years[c.years.length - 1], prevRow = c.years[c.years.length - 2];
  const g = lastRow.revenue && prevRow.revenue ? lastRow.revenue / prevRow.revenue - 1 : 0;
  for (const [q, st, en, filedMd] of [[1, '01-01', '03-31', '05-05'], [2, '04-01', '06-30', '08-05'], [3, '07-01', '09-30', '11-05']] as const) {
    if (`${cy}-${filedMd}` > asOf) continue;
    for (const [k, v] of Object.entries(lastRow)) {
      if (!tagOf[k] || !Number.isFinite(v)) continue;
      const scaled = instantFields.has(k) ? v * (1 + g * q / 4) : (v / 4) * (1 + g) * (0.94 + 0.04 * q);
      put(tagOf[k], 'USD', instantFields.has(k) ? { end: `${cy}-${en}`, val: Math.round(scaled), form: '10-Q', filed: `${cy}-${filedMd}`, fp: `Q${q}`, fy: cy } : { start: `${cy}-${st}`, end: `${cy}-${en}`, val: Math.round(scaled), form: '10-Q', filed: `${cy}-${filedMd}`, fp: `Q${q}`, fy: cy });
    }
  }
  return { cik: Number(c.cik), entityName: c.name, facts: { dei: { EntityCommonStockSharesOutstanding: { units: { shares: [{ end: `${cy}-06-30`, val: c.shares.at(-1)!, form: '10-Q', filed: `${cy}-08-01` }] } } }, 'us-gaap': gaap } };
}

function submissions(c: Co, asOf: string) {
  const forms: { form: string; date: string; items: string; doc: string }[] = [];
  const end = Date.parse(asOf);
  // Quarterly earnings releases (8-K item 2.02), 10-Qs and 10-Ks, and a handful of Form 4s.
  for (let t = end - 3 * 365 * 86_400_000; t < end; t += 91 * 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    forms.push({ form: '8-K', date: d, items: '2.02,9.01', doc: 'ex991.htm' });
    forms.push({ form: new Date(t).getUTCMonth() < 3 ? '10-K' : '10-Q', date: new Date(t + 5 * 86_400_000).toISOString().slice(0, 10), items: '', doc: 'report.htm' });
  }
  for (let k = 1; k <= (c.ticker === 'DRFT' ? 9 : 3); k++) forms.push({ form: '4', date: new Date(end - k * 9 * 86_400_000).toISOString().slice(0, 10), items: '', doc: 'form4.xml' });
  forms.sort((a, b) => b.date.localeCompare(a.date));
  c.earnDates = forms.filter((f) => f.form === '8-K').map((f) => f.date);
  return {
    cik: c.cik, name: c.name, sic: '0000', sicDescription: c.sic, exchanges: ['Synthetic'],
    filings: { recent: { accessionNumber: forms.map((_, i) => `9900000-${String(i).padStart(6, '0')}`), filingDate: forms.map((f) => f.date), reportDate: forms.map((f) => f.date), form: forms.map((f) => f.form), primaryDocument: forms.map((f) => f.doc), items: forms.map((f) => f.items) } },
  };
}

/** Write SEC-shaped replay fixtures for the fictional companies into `dir`. Returns earnings dates for price jumps. */
export function writeSecFixtures(dir: string, asOf: string) {
  mkdirSync(dir, { recursive: true });
  const cos = companies();
  const rec = (url: string, body: unknown) => writeFileSync(join(dir, fixtureName('sec', url)), JSON.stringify({ url, status: 200, body: JSON.stringify(body) }));
  rec('https://www.sec.gov/files/company_tickers.json', Object.fromEntries(cos.map((c, i) => [String(i), { cik_str: Number(c.cik), ticker: c.ticker, title: c.name }])));
  const earn: Record<string, string[]> = {};
  for (const c of cos) {
    rec(`https://data.sec.gov/api/xbrl/companyfacts/CIK${c.cik}.json`, companyFacts(c, asOf));
    rec(`https://data.sec.gov/submissions/CIK${c.cik}.json`, submissions(c, asOf));
    earn[c.ticker] = c.earnDates ?? [];
  }
  return earn;
}

// ---------- prices ----------

export interface Bar { date: string; open: number; high: number; low: number; close: number; volume: number }

function businessDays(end: string, years: number) {
  const out: string[] = [];
  const e = Date.parse(`${end}T00:00:00Z`);
  for (let t = e - years * 365 * 86_400_000; t <= e; t += 86_400_000) { const d = new Date(t); if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10)); }
  return out;
}

/** One market factor plus per-asset beta, drift regimes, idiosyncratic noise and earnings jumps. */
export function syntheticPrices(asOf: string, earn: Record<string, string[]>, yields10y: { date: string; value: number }[]) {
  const dates = businessDays(asOf, 5);
  const r = rng(20261023);
  const market = dates.map(() => 0.09 / 252 + (0.17 / Math.sqrt(252)) * gaussian(r));
  const spec: Record<string, { start: number; beta: number; vol: number; drift: (i: number, n: number) => number; seed: number; volume: number }> = {
    SPY: { start: 420, beta: 1, vol: 0.02, drift: () => 0, seed: 1, volume: 7e7 },
    QQQ: { start: 360, beta: 1.2, vol: 0.06, drift: () => 0.01 / 252, seed: 2, volume: 4e7 },
    NOVA: { start: 40, beta: 1.4, vol: 0.38, drift: (i, n) => (i < n * 0.6 ? 0.35 : 0.1) / 252, seed: 3, volume: 6e6 },
    FORG: { start: 32, beta: 0.8, vol: 0.14, drift: () => 0.0, seed: 4, volume: 3e6 },
    DRFT: { start: 50, beta: 1.1, vol: 0.42, drift: (i, n) => (i < n * 0.4 ? 0.02 : -0.32) / 252, seed: 5, volume: 4e6 },
    MINE: { start: 25, beta: 1.0, vol: 0.55, drift: (i) => (Math.sin(i / 120) * 0.6) / 252, seed: 6, volume: 5e6 },
    CLDX: { start: 60, beta: 1.3, vol: 0.32, drift: () => 0.15 / 252, seed: 7, volume: 3e6 },
    SAAS: { start: 22, beta: 1.5, vol: 0.45, drift: () => 0.05 / 252, seed: 8, volume: 2e6 },
    EURO1: { start: 80, beta: 0.7, vol: 0.2, drift: () => 0.04 / 252, seed: 9, volume: 1e6 },
  };
  const out: Record<string, Bar[]> = {};
  for (const [sym, s] of Object.entries(spec)) {
    const rr = rng(1000 + s.seed);
    let p = s.start;
    const jumps = new Set(earn[sym] ?? []);
    out[sym] = dates.map((d, i) => {
      let ret = s.beta * market[i] + s.drift(i, dates.length) + (s.vol / Math.sqrt(252)) * gaussian(rr);
      if (jumps.has(d)) ret += (rr() - 0.45) * 0.18;
      const open = p;
      p = Math.max(0.5, p * (1 + ret));
      const hi = Math.max(open, p) * (1 + rr() * 0.012), lo = Math.min(open, p) * (1 - rr() * 0.012);
      return { date: d, open: +open.toFixed(4), high: +hi.toFixed(4), low: +lo.toFixed(4), close: +p.toFixed(4), volume: Math.round(s.volume * (0.6 + rr() * 0.8)) };
    });
  }
  // TLT priced from the real recorded 10-year yield with duration 16.5 and a small carry, so empirical duration can be checked.
  const ym = new Map(yields10y.map((y) => [y.date, y.value]));
  let p = 95, prevY: number | null = null;
  out.TLT = [];
  for (const d of dates) {
    const y = ym.get(d);
    if (y === undefined) continue;
    const ret = prevY === null ? 0 : -16.5 * ((y - prevY) / 100) + 0.04 / 252;
    prevY = y;
    const open = p; p *= 1 + ret;
    out.TLT.push({ date: d, open: +open.toFixed(4), high: +Math.max(open, p).toFixed(4), low: +Math.min(open, p).toFixed(4), close: +p.toFixed(4), volume: 2e7 });
  }
  return out;
}

/** A synthetic NOVA option chain with skew and an upward term structure. */
export function syntheticChain(asOf: string, spot: number) {
  const exps = [16, 37, 65, 121].map((d) => new Date(Date.parse(asOf) + d * 86_400_000).toISOString().slice(0, 10));
  const r = rng(77);
  const contracts: any[] = [];
  for (const [j, e] of exps.entries()) {
    const T = (Date.parse(e) - Date.parse(asOf)) / (365 * 86_400_000);
    for (let k = Math.round(spot * 0.7 / 5) * 5; k <= spot * 1.3; k += 5) {
      const m = Math.log(k / spot);
      const iv = 0.46 + 0.03 * j - 0.35 * m + 0.6 * m * m;
      for (const type of ['call', 'put'] as const) {
        const px = bsm({ type, S: spot, K: k, T, r: 0.04, sigma: iv }).price;
        if (px < 0.05) continue;
        const half = Math.max(0.02, px * 0.03);
        contracts.push({ type, strike: k, expiry: e, bid: +(px - half).toFixed(2), ask: +(px + half).toFixed(2), last: +px.toFixed(2), iv: null, volume: Math.round(50 + r() * 2000 * Math.exp(-8 * m * m)), openInterest: Math.round(200 + r() * 9000 * Math.exp(-6 * m * m)) });
      }
    }
  }
  return { underlying: spot, contracts, expirations: exps };
}
