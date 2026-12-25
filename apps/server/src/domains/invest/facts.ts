/**
 * Fact sheets and number provenance. Every number an analysis may cite is registered here with its source and as-of
 * date. The checker extracts numbers from generated text and fails any that no fact (or exempt pattern) explains.
 */

export type Unit = 'pct' | 'pp' | 'money' | 'price' | 'ratio' | 'x' | 'count' | 'days' | 'years' | 'bp' | 'score' | 'shares' | 'level';

export interface Fact {
  id: string; label: string; value: number; unit: Unit; source: string; asOf: string; section: string;
  /** Currency for money/price units. */
  ccy?: string;
  stale?: boolean;
}

export interface Missing { label: string; reason: string; section: string }

export class FactSheet {
  facts: Fact[] = [];
  missing: Missing[] = [];
  private seq = 0;
  constructor(public subject: string) {}

  add(section: string, label: string, value: number | null | undefined, unit: Unit, source: string, asOf: string, extra: Partial<Fact> = {}) {
    if (value === null || value === undefined || !Number.isFinite(value)) { this.missing.push({ label, reason: '无法计算或数据缺失', section }); return null; }
    const f: Fact = { id: `F${++this.seq}`, label, value, unit, source, asOf, section, ...extra };
    this.facts.push(f);
    return f;
  }
  miss(section: string, label: string, reason: string) { this.missing.push({ label, reason, section }); }
  merge(other: FactSheet) { for (const f of other.facts) this.facts.push({ ...f, id: `F${++this.seq}` }); this.missing.push(...other.missing); return this; }
  section(name: string) { return this.facts.filter((f) => f.section === name); }

  /** Compact table for the model: id, label, formatted value, source, as-of. */
  toPrompt(sections?: string[]) {
    const fs = sections ? this.facts.filter((f) => sections.includes(f.section)) : this.facts;
    const ms = sections ? this.missing.filter((m) => sections.includes(m.section)) : this.missing;
    const lines = fs.map((f) => `${f.id} | ${f.section} | ${f.label} | ${format(f)} | ${f.source} | ${f.asOf}${f.stale ? ' | 可能过期' : ''}`);
    return `事实表（只能引用这里的数字，写法与「数值」一列一致）：\nID | 板块 | 指标 | 数值 | 来源 | 日期\n${lines.join('\n')}${ms.length ? `\n\n缺失的数据（必须如实说缺失，不能估）：\n${ms.map((m) => `- ${m.section}·${m.label}：${m.reason}`).join('\n')}` : ''}`;
  }
  toJSON() { return { subject: this.subject, facts: this.facts.map((f) => ({ ...f, display: format(f) })), missing: this.missing }; }

  static fromJSON(j: { subject: string; facts: Fact[]; missing: Missing[] }) {
    const s = new FactSheet(j.subject);
    s.facts = j.facts.map(({ display: _d, ...f }: Fact & { display?: string }) => f);
    s.missing = [...j.missing];
    s.seq = s.facts.reduce((m, f) => Math.max(m, Number(f.id.slice(1)) || 0), 0);
    return s;
  }

  /** Prefix every label (for side-by-side comparison sheets). */
  prefixed(prefix: string) {
    const s = new FactSheet(this.subject);
    for (const f of this.facts) s.add(f.section, `${prefix}·${f.label}`, f.value, f.unit, f.source, f.asOf, { ccy: f.ccy, stale: f.stale });
    for (const m of this.missing) s.miss(m.section, `${prefix}·${m.label}`, m.reason);
    return s;
  }
}

const trim = (s: string) => s.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
export function fixed(x: number, d: number) { return trim(x.toFixed(d)); }

/** Chinese-style money: 万 / 亿 / 万亿 with up to 3 significant decimals. */
export function money(x: number, ccy = 'USD') {
  const sym = ccy === 'USD' ? '$' : ccy === 'CNY' ? '¥' : ccy === 'EUR' ? '€' : ccy === 'HKD' ? 'HK$' : `${ccy} `;
  const a = Math.abs(x), sign = x < 0 ? '-' : '';
  if (a >= 1e12) return `${sign}${sym}${fixed(a / 1e12, 2)}万亿`;
  if (a >= 1e8) return `${sign}${sym}${fixed(a / 1e8, 1)}亿`;
  if (a >= 1e4) return `${sign}${sym}${fixed(a / 1e4, 1)}万`;
  return `${sign}${sym}${fixed(a, 2)}`;
}

export function format(f: Pick<Fact, 'value' | 'unit' | 'ccy'>) {
  const v = f.value;
  switch (f.unit) {
    case 'pct': return v !== 0 && Math.abs(v) < 0.00005 ? `${v < 0 ? '-' : ''}<0.01%` : `${fixed(v * 100 + 0, Math.abs(v) < 0.1 ? 2 : 1).replace(/^-0$/, '0')}%`;
    case 'pp': return `${fixed(v * 100, Math.abs(v) < 0.1 ? 2 : 1)} 个百分点`;
    case 'money': return money(v, f.ccy);
    case 'price': return `${v < 0 ? '-' : ''}${f.ccy === 'USD' || !f.ccy ? '$' : `${f.ccy} `}${fixed(Math.abs(v), Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 10 ? 2 : 4)}`;
    case 'ratio': return fixed(v, 2);
    case 'x': return `${fixed(v, 1)} 倍`;
    case 'count': return String(Math.round(v));
    case 'days': return `${Math.round(v)} 天`;
    case 'years': return `${fixed(v, 1)} 年`;
    case 'bp': return `${Math.round(v)} 个基点`;
    case 'score': return fixed(v, 1);
    case 'shares': return v >= 1e8 ? `${fixed(v / 1e8, 2)}亿股` : v >= 1e4 ? `${fixed(v / 1e4, 1)}万股` : `${Math.round(v)}股`;
    case 'level': return fixed(v, 2);
  }
}

// ---------- provenance ----------

export interface Extracted { raw: string; value: number; index: number; end: number; pct: boolean; scale: number }

const scaleWords: [RegExp, number][] = [[/^万亿/, 1e12], [/^千亿/, 1e11], [/^亿/, 1e8], [/^千万/, 1e7], [/^百万/, 1e6], [/^万/, 1e4], [/^[Tt](?![a-z])/, 1e12], [/^[Bb](?![a-z])/, 1e9], [/^[Mm](?![a-z])/, 1e6], [/^[Kk](?![a-z])/, 1e3]];

/** Numbers in text with their scale words and percent signs. */
export function extractNumbers(text: string): Extracted[] {
  const out: Extracted[] = [];
  const re = /(?<![A-Za-z0-9_.])(?:[-−+]\s*[$€£¥￥]\s*|[$€£¥￥]\s*[-−+]?\s*|[-−+]?)\d[\d,]*(?:\.\d+)?/g;
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    const index = m.index!;
    const after = text.slice(index + raw.length, index + raw.length + 6);
    const before = text.slice(Math.max(0, index - 3), index);
    const value = Number(raw.replace(/[,\s$€£¥￥]/g, '').replace('−', '-'));
    if (!Number.isFinite(value)) continue;
    let scale = 1;
    const a = after.replace(/^\s/, '');
    // Tenor labels (3M, 1Y, 10Y) are not millions or years of money.
    const tenor = /^[YMDWQ](?![A-Za-z])/.test(after) && Number.isInteger(value) && Math.abs(value) <= 60;
    if (!tenor) for (const [w, s] of scaleWords) if (w.test(a)) { scale = s; break; }
    const pct = /^\s?(%|％|个百分点|百分点)/.test(after);
    out.push({ raw: `${before.slice(-1) === '$' ? '$' : ''}${raw}${tenor ? '' : a.match(/^(%|万亿|亿|万|倍|[BMKT](?![a-z]))/)?.[0] ?? ''}`, value, index, end: index + raw.length, pct, scale });
  }
  return out;
}

/** Patterns that are not data claims: years, dates, list markers, counts of things, indicator windows, tenor labels. */
function exempt(text: string, n: Extracted) {
  const after = text.slice(n.end, n.end + 12);
  const before = text.slice(Math.max(0, n.index - 8), n.index);
  const v = n.value;
  if (Number.isInteger(v) && v >= 1900 && v <= 2100 && !n.pct && n.scale === 1 && /^(\s?年|[-/.]\d|\s?财年|\s?Q|\s|$|[，。、；）)])/.test(after) && !/^\s?(美元|元|倍)/.test(after)) return 'year';
  if (/^\s?(月|日|号|季度|Q)/.test(after) && v <= 31 && Number.isInteger(v)) return 'date';
  // Month and day parts of ISO or slash dates (2023-10-24, 10/24/2023).
  if (Number.isInteger(v) && Math.abs(v) <= 31 && (/\d{4}[-/]\d{0,2}[-/]?$/.test(text.slice(Math.max(0, n.index - 8), n.index)) || /^[-/]\d{1,2}[-/]\d{2,4}/.test(after))) return 'date';
  if (/(^|\n)\s*$/.test(before) && /^[.、)]\s/.test(after)) return 'list';
  if (/第\s?$/.test(before)) return 'ordinal';
  // Counting words: "3 个风险", "两到 3 条".
  if (Number.isInteger(v) && v <= 12 && /^\s?(个|项|条|种|类|步|方面|层|次|位|只|家|章|节|件|点(?![0-9])|大|方案)/.test(after) && !/^\s?个(百分点|基点|月)/.test(after)) return 'count';
  // Indicator windows and option deltas: 50 日均线, 14 日 RSI, 25 delta, 95% VaR (confidence levels).
  if (Number.isInteger(v) && /^\s?(日|天|周|个交易日|个月)\s?[^\s，。,；;、：:]{0,3}?(均线|移动平均|RSI|波动|EMA|SMA|高|低|滚动|均量|收益|涨跌|统计|回看|样本|窗口)/.test(after)) return 'window';
  if (Number.isInteger(v) && /(RSI|ATR|ADX|EMA|SMA|MA|MACD|CCI|MFI|布林带?)\s?[(（]\s?$/.test(before)) return 'params';
  if (Number.isInteger(v) && /^\s?(Δ|delta|Delta)/.test(after)) return 'delta';
  if ((v === 95 || v === 99 || v === 90) && n.pct && /(VaR|CVaR|置信)/.test(text.slice(Math.max(0, n.index - 12), n.index + 16))) return 'confidence';
  // Tenor and horizon labels attached to letters: 1Y, 3M, 10Y, MACD(12,26,9).
  if (/^[YMDWQ](?![a-z])/.test(after) && !n.pct) return 'tenor';
  if (/MACD\s?\($/.test(before) || /^\s?[,，]\s?\d+\s?[,，]\s?\d+\)/.test(after)) return 'params';
  return null;
}

/** All the ways a fact can legitimately appear in text, as numbers on a comparable scale. */
function representations(f: Fact, percent: boolean): number[] {
  const v = f.value;
  switch (f.unit) {
    case 'pct': case 'pp': return percent ? [v * 100] : [v];
    case 'bp': return percent ? [v / 100] : [v];
    default: return percent ? [] : [v];
  }
}

function matches(n: Extracted, f: Fact) {
  const val = n.value * n.scale;
  for (const cand of representations(f, n.pct)) {
      // Provenance is directional: equal magnitudes with opposite signs are different claims.
      if (Math.sign(val) !== Math.sign(cand)) continue;
      if (cand === 0 && val === 0) return true;
      if (cand === 0) continue;
      // Accept any rounding of the fact to the precision written in the text.
      const decimals = (String(n.raw).match(/\.(\d+)/)?.[1].length ?? 0);
      const unitScale = n.scale;
      const tol = Math.max(Math.abs(cand) * 0.005, (0.5 * 10 ** -decimals) * unitScale + 1e-12);
      if (Math.abs(val - cand) <= tol) return true;
  }
  return false;
}

export interface ProvenanceReport { ok: boolean; checked: number; unsourced: { raw: string; context: string }[]; exempted: number }

function supportingCountKind(text: string, number: Extracted) {
  if (number.pct || number.scale !== 1 || !Number.isInteger(number.value) || number.value < 0 || /^[$€£¥]/.test(number.raw)) return null;
  const after = text.slice(number.end, number.end + 45);
  const before = text.slice(Math.max(0, number.index - 30), number.index);
  if (/^\s*(?:个\s*)?(?:共同\s*)?交易日/.test(after) || /^\s*(?:common\s+)?trading\s+days\b/i.test(after) || /(?:共同交易日|trading\s+days)\s*[:：]?\s*$/i.test(before)) return 'trading-days';
  if (/^\s*(?:个\s*)?样本/.test(after) || /样本(?:数)?\s*[:：]?\s*$/.test(before) || /^\s*samples?\b/i.test(after)) return 'samples';
  if (/^\s*(?:个\s*)?观测(?:日|值|点)/.test(after) || /^\s*observations?\b/i.test(after) || /observations?\s*[:：]?\s*$/i.test(before)) return 'observations';
  return null;
}

export function checkProvenance(text: string, facts: readonly Fact[], extraAllowed: readonly number[] = []): ProvenanceReport {
  const nums = extractNumbers(text);
  // Source metadata can substantiate its own sample count, never an unrelated money/return claim.
  const supportingCounts = facts.flatMap((fact) => [fact.label, fact.source].flatMap((source) => extractNumbers(source).flatMap((number) => {
    const kind = supportingCountKind(source, number);
    return kind ? [{ value: number.value, kind }] : [];
  })));
  const unsourced: ProvenanceReport['unsourced'] = [];
  let exempted = 0;
  for (const n of nums) {
    if (exempt(text, n)) { exempted++; continue; }
    if (facts.some((f) => matches(n, f))) continue;
    const countKind = supportingCountKind(text, n);
    if (countKind && supportingCounts.some((count) => count.kind === countKind && count.value === n.value)) continue;
    if (extraAllowed.some((a) => Math.abs(a - n.value * n.scale) <= Math.max(1e-9, Math.abs(a) * 0.005))) continue;
    unsourced.push({ raw: n.raw, context: text.slice(Math.max(0, n.index - 20), n.index + 24).replace(/\s+/g, ' ') });
  }
  return { ok: unsourced.length === 0, checked: nums.length - exempted, unsourced, exempted };
}
