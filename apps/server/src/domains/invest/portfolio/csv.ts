/**
 * Forgiving holdings CSV parser. Handles common broker exports (Fidelity, Schwab, Vanguard, Interactive Brokers,
 * 富途 / 老虎 style Chinese headers), delimiters, quotes, BOMs, preamble and total rows, currency symbols,
 * parenthesised negatives, European decimals and option symbols. Every skipped or doubtful row is reported.
 */

import { readCsvRows } from '../../../csv.js';

export interface ParsedHolding {
  row: number; account: string; symbol: string; name: string; assetClass: string; currency: string;
  quantity: number; price: number | null; costBasis: number | null; marketValue: number | null;
  optionType?: 'call' | 'put'; strike?: number; expiry?: string; multiplier?: number; underlying?: string;
  acquired?: string | null;
}
export interface ParseIssue { row: number; level: 'error' | 'warn'; message: string; raw?: string; blocksCommit?: 'option-contract' }
export interface ParseResult { holdings: ParsedHolding[]; issues: ParseIssue[]; format: string; columns: Record<string, string>; rows: number }

const aliases: Record<string, string[]> = {
  symbol: ['symbol', 'ticker', 'symbol/cusip', 'instrument', 'security', 'code', '代码', '股票代码', '证券代码', '标的代码', '代號'],
  name: ['description', 'name', 'security description', 'investment name', 'security name', 'financial instrument description', '名称', '股票名称', '证券名称', '名稱'],
  quantity: ['quantity', 'qty', 'shares', 'units', 'position', 'quantity/shares', '数量', '持仓数量', '持股数量', '持仓', '股数', '数量(股)', '持倉數量'],
  price: ['price', 'last price', 'current price', 'share price', 'mark price', 'close price', 'last', 'market price', '现价', '市价', '最新价', '当前价', '收盘价', '現價'],
  value: ['market value', 'current value', 'value', 'total value', 'position value', 'mkt val (market value)', '市值', '持仓市值', '最新市值'],
  costTotal: ['cost basis total', 'cost basis', 'total cost', 'cost', 'book value', 'cost basis ($)', '成本', '持仓成本', '总成本', '成本金额'],
  costPer: ['average cost', 'avg cost', 'average cost basis', 'cost basis per share', 'avg price', 'cost price', 'unit cost', '成本价', '平均成本', '摊薄成本价', '持仓均价', '成本均价', '均价'],
  currency: ['currency', 'ccy', '币种', '货币', '幣種'],
  account: ['account', 'account name', 'account number', 'account name/number', '账户', '账户名称', '賬戶'],
  assetClass: ['asset class', 'asset type', 'security type', 'type', 'category', '资产类别', '类型', '品种'],
  multiplier: ['contract multiplier', 'multiplier', 'contract size', '合约乘数', '乘数'],
  acquired: ['date acquired', 'acquired', 'open date', 'trade date', '买入日期', '建仓日期'],
};

const norm = (s: string) => s.replace(/^﻿/, '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/[*:]+$/, '');

/** Split one CSV line honouring quotes; delimiter auto-detected by the caller. */
export function splitLine(line: string, d: string) {
  const out: string[] = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === d) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

function detectDelimiter(text: string) {
  let best = ',';
  let bestScore = -1;
  for (const delimiter of [',', ';', '\t', '|']) {
    let records: string[][];
    try {
      records = readCsvRows(text, delimiter).slice(0, 20);
    } catch {
      // An unmatched quote is delimiter-independent; let the final parse report it.
      continue;
    }
    const widths = records.map((record) => record.length);
    const score = widths.filter((width) => width > 1).length * 100 + Math.max(0, ...widths);
    if (score > bestScore) { best = delimiter; bestScore = score; }
  }
  return best;
}

/** Parse money/number strings: $1,234.56, (12.30), -5%, 1.234,56 (European), ¥1,000, 1,2万 not supported → null. */
export function normalizedNumericText(s: string | undefined, european = false): string | null {
  if (s === undefined) return null;
  let t = s.trim();
  if (!t || /^(--|-|n\/?a|na|null|none|—|–)$/i.test(t)) return null;
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t.replace(/^[^\d-]+/, ''));
  // A trailing currency code is only stripped after a digit ("12.5 USD"); words like "abc" stay unparseable.
  t = t.replace(/[()$€£¥￥HK$US$\s+]/g, '').replace(/^-/, '').replace(/%$/, '').replace(/(?<=\d)[A-Z]{3}$/i, '');
  if (european || /^\d+(?:\.\d{3})*,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/,/g, '');
  if (!/^\d*\.?\d+(e[-+]?\d+)?$/i.test(t)) return null;
  return `${neg ? '-' : ''}${t}`;
}

export function num(s: string | undefined, european = false): number | null {
  const text = normalizedNumericText(s, european);
  if (text === null) return null;
  const v = Number(text);
  if (!Number.isFinite(v)) return null;
  return v;
}

const months: Record<string, string> = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };

/** Recognise option symbols: OCC (AAPL  261120C00150000), Fidelity (-AAPL261120C150), Schwab (AAPL 11/20/2026 150.00 C), IB (AAPL 20NOV26 150 C). */
export function parseOptionSymbol(s: string): { underlying: string; expiry: string; type: 'call' | 'put'; strike: number } | null {
  const t = s.trim().replace(/^-/, '').toUpperCase();
  let m = t.match(/^([A-Z.]{1,6})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  if (m) return { underlying: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}`, type: m[5] === 'C' ? 'call' : 'put', strike: Number(m[6]) / 1000 };
  m = t.match(/^([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d+(?:\.\d+)?)$/);
  if (m) return { underlying: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}`, type: m[5] === 'C' ? 'call' : 'put', strike: Number(m[6]) };
  m = t.match(/^([A-Z.]{1,6})\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d+(?:\.\d+)?)\s+([CP])(?:ALL|UT)?$/);
  if (m) return { underlying: m[1], expiry: `${m[4]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, type: m[6] === 'C' ? 'call' : 'put', strike: Number(m[5]) };
  m = t.match(/^([A-Z.]{1,6})\s+(\d{1,2})([A-Z]{3})(\d{2})\s+(\d+(?:\.\d+)?)\s+([CP])$/);
  if (m && months[m[3]]) return { underlying: m[1], expiry: `20${m[4]}-${months[m[3]]}-${m[2].padStart(2, '0')}`, type: m[6] === 'C' ? 'call' : 'put', strike: Number(m[5]) };
  return null;
}

function assetClassOf(raw: string | undefined, symbol: string, name: string) {
  const r = (raw ?? '').toLowerCase();
  if (/opt|期权/.test(r)) return 'option';
  if (/crypto|加密|数字货币/.test(r)) return 'crypto';
  if (/etf|exchange.traded/.test(r) || /\bETF\b/i.test(name)) return 'etf';
  if (/fund|mutual|基金/.test(r)) return 'fund';
  if (/bond|fixed|债/.test(r)) return 'bond';
  if (/cash|money market|现金|货币基金/.test(r) || /^(cash|spaxx|fdrxx|swvxx|vmfxx|core\*)/i.test(symbol)) return 'cash';
  if (/reit/.test(r)) return 'reit';
  return 'stock';
}

const totalRow = /^(total|account total|grand total|subtotal|合计|总计|小计|總計)/i;

export function parseHoldingsCsv(text: string, defaults: { account?: string; currency?: string } = {}): ParseResult {
  const issues: ParseIssue[] = [];
  if (!text.trim()) return { holdings: [], issues: [{ row: 0, level: 'error', message: '文件是空的' }], format: 'unknown', columns: {}, rows: 0 };
  const d = detectDelimiter(text.replace(/^\uFEFF/, ''));
  const records = readCsvRows(text.replace(/^\uFEFF/, ''), d).map((row) => row.map((cell) => cell.trim()));
  const lines = records.map((row) => row.join(d));
  // Header = first line that names a symbol column and at least one quantity/value column.
  let headerIdx = -1, map: Record<string, number> = {};
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const cells = records[i].map(norm);
    const m: Record<string, number> = {};
    for (const [k, list] of Object.entries(aliases)) {
      const j = cells.findIndex((c) => list.includes(c));
      if (j >= 0) m[k] = j;
    }
    if (m.symbol !== undefined && (m.quantity !== undefined || m.value !== undefined)) { headerIdx = i; map = m; break; }
  }
  if (headerIdx < 0) return { holdings: [], issues: [{ row: 0, level: 'error', message: '没找到表头：需要至少包含「代码/Symbol」和「数量/Quantity」或「市值/Market Value」两列' }], format: 'unknown', columns: {}, rows: 0 };
  const header = records[headerIdx];
  const columns = Object.fromEntries(Object.entries(map).map(([k, j]) => [k, header[j]]));
  const format = /account name\/number/i.test(lines[headerIdx]) ? 'schwab' : /cost basis total/i.test(lines[headerIdx]) ? 'fidelity' : /investment name/i.test(lines[headerIdx]) ? 'vanguard' : /financial instrument|mark price/i.test(lines[headerIdx]) ? 'ibkr' : /代码|代碼/.test(lines[headerIdx]) ? 'cn-broker' : 'generic';

  // Schwab puts the account on a preamble line ("Positions for account Individual ...XXXX as of ...").
  let account = defaults.account ?? '';
  const pre = lines.slice(0, headerIdx).join(' ');
  const pm = pre.match(/(?:positions for account|account)\s+([^,"\n]+?)(?:\s+as of|,|$)/i);
  if (pm && !account) account = pm[1].trim();

  const holdings: ParsedHolding[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const c = records[i];
    if (c.every((x) => !x)) continue;
    // A new header block (multi-account exports) resets nothing but is skipped.
    if (norm(c[map.symbol] ?? '') === norm(header[map.symbol])) continue;
    const symbolRaw = (c[map.symbol] ?? '').trim();
    const first = c.find((x) => x) ?? '';
    if (totalRow.test(symbolRaw) || totalRow.test(first)) continue;
    if (/^(the data and information|brokerage services|date downloaded|disclaimer)/i.test(first)) continue;
    if (!symbolRaw) { issues.push({ row: i + 1, level: 'warn', message: '没有代码，已跳过', raw }); continue; }
    const name = map.name !== undefined ? c[map.name] ?? '' : '';
    let qty = num(c[map.quantity]);
    const price = map.price !== undefined ? num(c[map.price]) : null;
    const value = map.value !== undefined ? num(c[map.value]) : null;
    const costTotal = map.costTotal !== undefined ? num(c[map.costTotal]) : null;
    const costPer = map.costPer !== undefined ? num(c[map.costPer]) : null;
    const numericColumns = [map.quantity, map.price, map.value, map.costTotal, map.costPer].filter((j): j is number => j !== undefined);
    const ambiguousThousands = numericColumns.some((j) => {
      const cell = c[j] ?? '';
      return /^\s*[$€£¥￥]?\(?-?\d{1,3},\d{3}(?:\.\d+)?\)?\s*$/.test(cell);
    });
    if (ambiguousThousands) issues.push({ row: i + 1, level: 'warn', message: `${symbolRaw}：含有形如 1,234 的数值，按千位分隔解析；若原意为小数，请在导入前改写为明确格式`, raw });
    const cls = assetClassOf(map.assetClass !== undefined ? c[map.assetClass] : undefined, symbolRaw, name);
    const opt = parseOptionSymbol(symbolRaw);
    const describedAsOption = cls === 'option' || /\b(?:call|put|option|options)\b|期权|认购|认沽|看涨|看跌/i.test(name);
    if (describedAsOption && !opt) {
      issues.push({ row: i + 1, level: 'error', message: `${symbolRaw}：无法识别期权的方向、行权价和到期日，未按普通股票导入`, raw, blocksCommit: 'option-contract' });
      continue;
    }
    const importedMultiplier = map.multiplier !== undefined ? num(c[map.multiplier]) : null;
    if (opt && map.multiplier !== undefined && (importedMultiplier === null || importedMultiplier <= 0)) {
      issues.push({ row: i + 1, level: 'error', message: `${symbolRaw}：期权合约乘数缺失或无效，未导入本行`, raw, blocksCommit: 'option-contract' });
      continue;
    }
    const multiplier = opt ? (importedMultiplier ?? 100) : 1;
    if (cls === 'cash' && qty === null && value !== null) qty = value;
    if (qty === null) {
      if (value !== null && price) { qty = value / (price * multiplier); issues.push({ row: i + 1, level: 'warn', message: `${symbolRaw}：缺少数量，用市值 ÷（价格 × 合约乘数 ${multiplier}）推算`, raw }); }
      else { issues.push({ row: i + 1, level: 'error', message: `${symbolRaw}：数量无法识别（「${c[map.quantity] ?? ''}」）`, raw }); continue; }
    }
    if (!Number.isFinite(qty)) { issues.push({ row: i + 1, level: 'error', message: `${symbolRaw}：推算数量超出可表示范围，未导入本行`, raw }); continue; }
    if (qty === 0) { issues.push({ row: i + 1, level: 'warn', message: `${symbolRaw}：数量为 0，已跳过`, raw }); continue; }
    const derivedPrice = price ?? (value !== null && qty ? value / (qty * multiplier) : null);
    const costBasis = costTotal ?? (costPer !== null ? costPer * qty * multiplier : null);
    if (costTotal !== null && costPer !== null && Math.abs(costPer * qty * multiplier - costTotal) > Math.max(1, Math.abs(costTotal) * 0.02)) issues.push({ row: i + 1, level: 'warn', message: `${symbolRaw}：总成本和成本价×数量对不上，使用总成本`, raw });
    if (price !== null && value !== null && Math.abs(price * qty * multiplier - value) > Math.max(1, Math.abs(value) * 0.02)) issues.push({ row: i + 1, level: 'warn', message: `${symbolRaw}：价格×数量与市值相差超过 2%`, raw });
    const ccyRaw = map.currency !== undefined ? (c[map.currency] ?? '').toUpperCase() : '';
    const currency = /^[A-Z]{3}$/.test(ccyRaw) ? ccyRaw : /HK\$|港/.test(raw) ? 'HKD' : /[¥￥]/.test(raw) && !/JPY/.test(raw) ? 'CNY' : defaults.currency ?? 'USD';
    const acct = map.account !== undefined && c[map.account] ? c[map.account] : account;
    const symbol = opt ? symbolRaw.replace(/^-/, '').replace(/\s+/g, ' ').toUpperCase() : symbolRaw.replace(/\*+$/, '').toUpperCase();
    holdings.push({
      row: i + 1, account: acct, symbol, name, assetClass: opt ? 'option' : cls, currency, quantity: qty, price: derivedPrice, costBasis, marketValue: value,
      ...(opt ? { optionType: opt.type, strike: opt.strike, expiry: opt.expiry, multiplier, underlying: opt.underlying } : {}),
      acquired: map.acquired !== undefined ? c[map.acquired] || null : null,
    });
  }
  if (!holdings.length && !issues.some((x) => x.level === 'error')) issues.push({ row: headerIdx + 1, level: 'error', message: '表头之后没有可识别的持仓行' });
  return { holdings, issues, format, columns, rows: holdings.length };
}

/** Merge rows of the same symbol in the same account into one holding with lots. */
export function mergeLots(rows: readonly ParsedHolding[]) {
  const m = new Map<string, ParsedHolding & { lots: { quantity: number; costBasis: number | null; acquired: string | null }[] }>();
  for (const r of rows) {
    const k = JSON.stringify([r.account, r.symbol, r.currency, r.multiplier ?? null]);
    const e = m.get(k);
    if (!e) { m.set(k, { ...r, lots: [{ quantity: r.quantity, costBasis: r.costBasis, acquired: r.acquired ?? null }] }); continue; }
    e.quantity += r.quantity;
    e.costBasis = e.costBasis !== null && r.costBasis !== null ? e.costBasis + r.costBasis : null;
    e.marketValue = e.marketValue !== null && r.marketValue !== null ? e.marketValue + r.marketValue : null;
    if (e.marketValue !== null && e.quantity !== 0 && (e.multiplier ?? 1) > 0) e.price = e.marketValue / (e.quantity * (e.multiplier ?? 1));
    else if (e.price !== null && r.price !== null && e.quantity !== r.quantity) e.price = (e.price * (e.quantity - r.quantity) + r.price * r.quantity) / e.quantity;
    e.lots.push({ quantity: r.quantity, costBasis: r.costBasis, acquired: r.acquired ?? null });
  }
  return [...m.values()];
}
