/**
 * Deterministic tools shared by workflow nodes and 探图: a safe calculator, a weighted comparison matrix, extraction of
 * numbers and dates from text, citation formatting and timeline building. No model calls; every failure is a ToolError
 * whose message tells the user what to fix.
 */

export class ToolError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

function calendarParts(year: number, month: number, day: number) {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// ---------- calc ----------

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string } | { t: '('; } | { t: ')' } | { t: ',' };

const fns: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt, abs: Math.abs, ln: Math.log, log10: Math.log10, log2: Math.log2, exp: Math.exp, floor: Math.floor, ceil: Math.ceil,
  round: (x, d = 0) => {
    if (!Number.isInteger(d)) throw new ToolError('CALC_ROUND_DIGITS', 'round 的小数位数需要填写整数');
    const shift = (value: number, places: number) => { const [mantissa, exponent = '0'] = String(value).split('e'); return Number(`${mantissa}e${Number(exponent) + places}`); };
    const shifted = shift(x, d);
    // Decimal shift avoids the common 1.005 * 100 binary representation error.
    // Round the magnitude so negative ties are symmetric (half away from zero).
    if (!Number.isFinite(shifted)) return d < 0 ? 0 : x;
    if (shifted === 0) return d < 0 ? 0 : x;
    const rounded = Math.sign(shifted) * Math.round(Math.abs(shifted));
    return shift(rounded, -d);
  },
  min: Math.min, max: Math.max, pow: Math.pow,
  // Finance: rate per period, number of periods, present value (loan amount positive gives a positive payment).
  pmt: (r, n, pv) => (r === 0 ? pv / n : (pv * r) / (1 - (1 + r) ** -n)),
  fv: (r, n, pmt, pv = 0) => (r === 0 ? pv + pmt * n : pv * (1 + r) ** n + (pmt * ((1 + r) ** n - 1)) / r),
  pv: (r, n, pmt) => (r === 0 ? pmt * n : (pmt * (1 - (1 + r) ** -n)) / r),
  cagr: (start, end, years) => (end / start) ** (1 / years) - 1,
};
const consts: Record<string, number> = { pi: Math.PI, e: Math.E };
const arity: Record<string, [number, number]> = { round: [1, 2], min: [1, 64], max: [1, 64], pow: [2, 2], pmt: [3, 3], fv: [3, 4], pv: [3, 3], cagr: [3, 3] };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const s = src.replace(/[，]/g, ',').replace(/[（]/g, '(').replace(/[）]/g, ')').replace(/[×]/g, '*').replace(/[÷]/g, '/');
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    // No thousands separators: a comma always separates function arguments.
    const num = /^(\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(%|万|亿)?/i.exec(s.slice(i));
    if (num && /[\d.]/.test(c)) {
      let v = Number(num[1] + (num[0].match(/e[+-]?\d+/i)?.[0] ?? ''));
      const unit = num[2];
      if (unit === '%') v /= 100; else if (unit === '万') v *= 1e4; else if (unit === '亿') v *= 1e8;
      out.push({ t: 'num', v }); i += num[0].length; continue;
    }
    const id = /^[A-Za-z_一-龥][\w一-龥]*/.exec(s.slice(i));
    if (id) { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
    if (s.startsWith('**', i)) { out.push({ t: 'op', v: '^' }); i += 2; continue; }
    if ('+-*/^%'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    if (c === '(' || c === ')' || c === ',') { out.push({ t: c } as Tok); i++; continue; }
    throw new ToolError('CALC_SYNTAX', `算式第 ${i + 1} 个字符「${c}」无法识别，只支持数字、变量、+ - * / ^ % 和括号`);
  }
  return out;
}

/** Evaluates an arithmetic expression without eval: recursive descent with a step limit. */
export type CalcVars = Record<string, number | number[]>;

const listFns: Record<string, (xs: number[]) => number> = {
  sum: (xs) => xs.reduce((a, b) => a + b, 0),
  avg: (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN),
  count: (xs) => xs.length,
};

export function calc(expression: string, vars: CalcVars = {}) {
  if (!expression?.trim()) throw new ToolError('CALC_EMPTY', '没有要计算的算式');
  if (expression.length > 2000) throw new ToolError('CALC_TOO_LONG', '算式超过 2000 个字符，请拆成几步');
  const toks = tokenize(expression);
  let p = 0, steps = 0;
  const peek = () => toks[p];
  const tick = () => { if (++steps > 10_000) throw new ToolError('CALC_TOO_COMPLEX', '算式太复杂'); };
  const expect = (t: string) => { if (peek()?.t !== t) throw new ToolError('CALC_SYNTAX', `这里缺少「${t}」`); p++; };
  const primary = (): number => {
    tick();
    const tok = toks[p++];
    if (!tok) throw new ToolError('CALC_SYNTAX', '算式不完整，结尾缺少数字或变量');
    if (tok.t === 'num') return tok.v;
    if (tok.t === '(') { const v = expr(); expect(')'); return v; }
    if (tok.t === 'op' && (tok.v === '-' || tok.v === '+')) { const v = power(); return tok.v === '-' ? -v : v; }
    if (tok.t === 'id') {
      if (peek()?.t === '(') {
        const lf = Object.hasOwn(listFns, tok.v.toLowerCase()) ? listFns[tok.v.toLowerCase()] : undefined;
        if (lf) {
          p++;
          const arg = toks[p++];
          if (arg?.t !== 'id' || !Array.isArray(vars[arg.v])) throw new ToolError('CALC_ARGS', `${tok.v} 需要一个列表变量，例如 ${tok.v}(工时)`);
          expect(')');
          return lf(vars[arg.v] as number[]);
        }
        const fn = Object.hasOwn(fns, tok.v.toLowerCase()) ? fns[tok.v.toLowerCase()] : undefined;
        if (!fn) throw new ToolError('CALC_UNKNOWN_FN', `不认识函数「${tok.v}」，可用：${Object.keys(fns).join('、')}`);
        p++;
        const args: number[] = [];
        if (peek()?.t !== ')') { args.push(expr()); while (peek()?.t === ',') { p++; args.push(expr()); } }
        expect(')');
        const [lo, hi] = arity[tok.v.toLowerCase()] ?? [1, 1];
        if (args.length < lo || args.length > hi) throw new ToolError('CALC_ARGS', `${tok.v} 需要 ${lo === hi ? lo : `${lo}-${hi}`} 个参数，收到 ${args.length} 个`);
        return fn(...args);
      }
      if (Object.hasOwn(vars, tok.v)) { const v = vars[tok.v]; if (Array.isArray(v)) throw new ToolError('CALC_LIST', `「${tok.v}」是一个列表，要用 sum、avg 或 count 汇总`); return v; }
      if (Object.hasOwn(consts, tok.v.toLowerCase())) return consts[tok.v.toLowerCase()];
      throw new ToolError('CALC_UNKNOWN_VAR', `变量「${tok.v}」没有赋值${Object.keys(vars).length ? `，已有：${Object.keys(vars).join('、')}` : ''}`);
    }
    throw new ToolError('CALC_SYNTAX', '算式格式不对，检查括号和运算符');
  };
  const power = (): number => { const b = primary(); if (peek()?.t === 'op' && (peek() as any).v === '^') { p++; return b ** unary(); } return b; };
  const unary = (): number => power();
  const term = (): number => {
    let v = unary();
    while (peek()?.t === 'op' && '*/%'.includes((peek() as any).v)) {
      tick();
      const op = (toks[p++] as any).v;
      const r = unary();
      if ((op === '/' || op === '%') && r === 0) throw new ToolError('CALC_DIV_ZERO', '除数为 0');
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  const expr = (): number => {
    let v = term();
    while (peek()?.t === 'op' && '+-'.includes((peek() as any).v)) { tick(); const op = (toks[p++] as any).v; const r = term(); v = op === '+' ? v + r : v - r; }
    return v;
  };
  const value = expr();
  if (p < toks.length) throw new ToolError('CALC_SYNTAX', '算式后面有多余内容，检查是否漏了运算符');
  if (!Number.isFinite(value)) throw new ToolError('CALC_NOT_FINITE', '结果不是有限数，检查是否对负数开方或取对数');
  return value;
}

/** Parses "a=1, b=2万" or {a: "1"} into numbers. */
export function parseVars(input: unknown): CalcVars {
  const out: CalcVars = {};
  const entries: [string, unknown][] = typeof input === 'string'
    ? input.split(/[\n;；，]|,(?=\s*[A-Za-z_\u4e00-\u9fa5][\w\u4e00-\u9fa5]*\s*[=:：])/).map((x) => x.split(/[=:：]/)).filter((x) => x.length === 2).map(([k, v]) => [k.trim(), v.trim()])
    : input && typeof input === 'object' ? Object.entries(input) : [];
  for (const [k, v] of entries) {
    if (!k) continue;
    if (!/^[A-Za-z_一-龥][\w一-龥]*$/.test(k)) throw new ToolError('CALC_BAD_VAR', `变量名「${k}」只能包含字母、数字、下划线和汉字，且不能以数字开头`);
    const text = typeof v === 'string' ? v.trim() : '';
    if (Array.isArray(v) || text.startsWith('[')) {
      let list: unknown;
      try { list = Array.isArray(v) ? v : JSON.parse(text); } catch { throw new ToolError('CALC_BAD_LIST', `「${k}」的列表格式不对，应为 [1, 2, 3]`); }
      if (!Array.isArray(list)) throw new ToolError('CALC_BAD_LIST', `「${k}」必须是数字列表，例如 [1, 2, 3]`);
      const nums = list.map((value, index) => {
        if (!Object.hasOwn(list, index) || (typeof value !== 'number' && !(typeof value === 'string' && value.trim()))) {
          throw new ToolError('CALC_BAD_LIST', `「${k}」第 ${index + 1} 项缺失或不是数字；请补上有限数字，或删除该项`);
        }
        const number = Number(value);
        if (!Number.isFinite(number)) throw new ToolError('CALC_BAD_LIST', `「${k}」第 ${index + 1} 项不是有限数字；请改为有限数字`);
        return number;
      });
      out[k] = nums;
      continue;
    }
    out[k] = typeof v === 'number' ? v : calc(/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, '') : String(v), out);
    if (!Number.isFinite(out[k] as number)) throw new ToolError('CALC_BAD_VAR', `「${k}」需要是有限数字`);
  }
  return out;
}

// ---------- compare ----------

export interface Criterion { name: string; weight: number; higherIsBetter?: boolean }
export interface OptionScores { name: string; scores: Record<string, number>; note?: string }

/**
 * Weighted decision matrix. Scores are min-max normalised per criterion (so units do not matter), weights are
 * normalised to sum 1. Sensitivity reports, for each criterion, the weight multiplier at which another option ties the winner (beyond it, that option wins).
 */
export function compareOptions(criteria: Criterion[], options: OptionScores[]) {
  if (!Array.isArray(criteria) || !criteria.length) throw new ToolError('COMPARE_NO_CRITERIA', '至少需要一个评估维度');
  if (!Array.isArray(options) || options.length < 2) throw new ToolError('COMPARE_FEW_OPTIONS', '至少需要两个方案才能比较');
  if (criteria.length > 30 || options.length > 30) throw new ToolError('COMPARE_TOO_MANY', '维度和方案各不超过 30 个');
  const names = new Set<string>();
  for (const c of criteria) {
    if (!c?.name) throw new ToolError('COMPARE_BAD_CRITERION', '每个维度都要有名称');
    if (!Number.isFinite(Number(c.weight)) || !(Number(c.weight) >= 0)) throw new ToolError('COMPARE_BAD_WEIGHT', `维度「${c.name}」的权重必须是非负数`);
    if (names.has(c.name)) throw new ToolError('COMPARE_DUPLICATE_CRITERION', `评估维度「${c.name}」重复，请使用不同名称`);
    names.add(c.name);
  }
  const optionNames = new Set<string>();
  for (const o of options) {
    if (!o?.name) throw new ToolError('COMPARE_BAD_OPTION', '每个方案都要有名称');
    if (optionNames.has(o.name)) throw new ToolError('COMPARE_DUPLICATE_OPTION', `方案「${o.name}」重复，请使用不同名称`);
    optionNames.add(o.name);
  }
  const scale = Math.max(...criteria.map((c) => Number(c.weight)));
  const base = criteria.map((c) => scale ? Number(c.weight) / scale : 0);
  const wsum = base.reduce((a, weight) => a + weight, 0);
  if (wsum <= 0) throw new ToolError('COMPARE_ZERO_WEIGHTS', '权重之和为 0');
  const missing: string[] = [];
  for (const o of options) for (const c of criteria) if (!Number.isFinite(Number(o.scores?.[c.name]))) missing.push(`${o.name}·${c.name}`);
  if (missing.length) throw new ToolError('COMPARE_MISSING_SCORES', `缺少分数：${missing.slice(0, 8).join('、')}${missing.length > 8 ? ` 等 ${missing.length} 项` : ''}`);
  const norm: Record<string, Record<string, number>> = Object.create(null);
  for (const c of criteria) {
    const vals = options.map((o) => Number(o.scores[c.name]));
    const lo = Math.min(...vals), hi = Math.max(...vals);
    for (const o of options) {
      const v = Number(o.scores[c.name]);
      const scale = Math.max(Math.abs(lo), Math.abs(hi));
      const range = hi - lo;
      const x = hi === lo ? 1 : Number.isFinite(range) ? (v - lo) / range : (v / scale - lo / scale) / (hi / scale - lo / scale);
      (norm[o.name] ??= Object.create(null))[c.name] = c.higherIsBetter === false ? 1 - x : x;
    }
  }
  const totalFor = (weights: number[]) => options.map((o) => ({ name: o.name, total: criteria.reduce((a, c, i) => a + (weights[i] / weights.reduce((s, w) => s + w, 0)) * norm[o.name][c.name], 0) }));
  const ranked = totalFor(base).sort((a, b) => b.total - a.total).map((r, i) => ({ ...r, rank: i + 1, total: Math.round(r.total * 1000) / 10 }));
  const winner = ranked[0].name;
  // Scaling one weight by m changes every option's numerator linearly (the denominator is shared), so the winner
  // changes exactly where its line crosses a rival's: m* = 1 + (S_win - S_rival) / (w_i * (n_rival - n_win)).
  const raw: Record<string, number> = Object.create(null);
  for (const o of options) raw[o.name] = criteria.reduce((a, c, i) => a + base[i] * norm[o.name][c.name], 0);
  const sensitivity = criteria.map((c, i) => {
    let best: { m: number; rival: string } | null = null;
    for (const o of options) {
      if (o.name === winner) continue;
      const slope = base[i] * (norm[o.name][c.name] - norm[winner][c.name]);
      if (!slope) continue;
      const m = 1 + (raw[winner] - raw[o.name]) / slope;
      if (m < 0 || !Number.isFinite(m)) continue;
      if (!best || Math.abs(Math.log(Math.max(m, 1e-9))) < Math.abs(Math.log(Math.max(best.m, 1e-9)))) best = { m, rival: o.name };
    }
    return best ? { criterion: c.name, flipsAt: Math.round(best.m * 100) / 100, newWinner: best.rival } : { criterion: c.name, flipsAt: null, newWinner: null };
  });
  const margin = ranked.length > 1 ? Math.round((ranked[0].total - ranked[1].total) * 10) / 10 : 0;
  return { ranked, winner, margin, sensitivity, weights: criteria.map((c, i) => ({ name: c.name, share: Math.round((base[i] / wsum) * 1000) / 10 })) };
}

// ---------- extract ----------

// Longer units first so that 「万元」 wins over 「万」 and 「mg」 over 「m」.
const unitRe = '(?:%|万元|亿元|美元|元|万|亿|USD|RMB|kcal|千卡|kg|公斤|km|公里|cm|mg|ml|毫升|克|g|米|m|小时|分钟|天|周|个月|月|年|岁|次|人|倍)?';

/** Pulls numbers with units, dates, percentages and links out of text. */
export function extractFacts(text: string, limit = 200) {
  if (typeof text !== 'string') throw new ToolError('EXTRACT_NOT_TEXT', '提取的内容必须是文字');
  const src = text.slice(0, 200_000);
  const numbers: { value: number; unit: string; raw: string; context: string }[] = [];
  const numRe = new RegExp(`(?<![\\w.])(-?\\d{1,3}(?:,\\d{3})+|-?\\d+(?:\\.\\d+)?)\\s?(${unitRe.slice(3, -2)})?(?![\\dA-Za-z])`, 'g');
  const dateRe = /(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?)?/g;
  const dates: { date: string; raw: string; context: string }[] = [];
  const ctx = (i: number, len: number) => src.slice(Math.max(0, i - 24), Math.min(src.length, i + len + 24)).replace(/\s+/g, ' ').trim();
  const dateSpans: [number, number][] = [];
  for (const m of src.matchAll(dateRe)) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null];
    if (y < 1000 || y > 2200 || !calendarParts(y, mo, d ?? 1)) continue;
    dates.push({ date: `${y}-${String(mo).padStart(2, '0')}${d ? `-${String(d).padStart(2, '0')}` : ''}`, raw: m[0], context: ctx(m.index!, m[0].length) });
    dateSpans.push([m.index!, m.index! + m[0].length]);
  }
  let dateIndex = 0;
  for (const m of src.matchAll(numRe)) {
    if (numbers.length >= limit) break;
    while (dateIndex < dateSpans.length && dateSpans[dateIndex][1] <= m.index!) dateIndex++;
    if (dateIndex < dateSpans.length && m.index! >= dateSpans[dateIndex][0]) continue;
    const value = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    numbers.push({ value, unit: m[2] ?? '', raw: m[0].trim(), context: ctx(m.index!, m[0].length) });
  }
  const links = [...new Set([...src.matchAll(/https?:\/\/[^\s)）\]」"'<>，。]+/g)].map((m) => m[0].replace(/[.,;:]+$/, '')))].slice(0, limit);
  return { numbers, dates: dates.slice(0, limit), links, percentages: numbers.filter((n) => n.unit === '%') };
}

// ---------- cite ----------

export interface SourceIn { title?: string; url?: string; date?: string; publisher?: string }

/** Numbers sources, drops duplicates (same URL ignoring tracking params) and flags malformed links. */
export function formatCitations(sources: SourceIn[], accessed = new Date().toISOString().slice(0, 10)) {
  if (!Array.isArray(sources)) throw new ToolError('CITE_NOT_LIST', '来源必须是一个列表');
  const seen = new Map<string, number>();
  const list: { n: number; title: string; url: string; date?: string; publisher?: string; host: string }[] = [];
  const problems: string[] = [];
  for (const s of sources.slice(0, 200)) {
    const title = String(s?.title ?? '').trim();
    const raw = String(s?.url ?? '').trim();
    let url: URL | null = null;
    try { url = raw ? new URL(raw) : null; } catch { /* reported below */ }
    if (!url || !/^https?:$/.test(url.protocol)) { problems.push(`「${title || raw || '无标题'}」的链接无效`); continue; }
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|spm|from|share|ref$)/i.test(k)) url.searchParams.delete(k);
    url.hash = '';
    const key = url.toString().replace(/\/$/, '');
    if (seen.has(key)) continue;
    const n = list.length + 1;
    seen.set(key, n);
    list.push({ n, title: title || url.hostname, url: url.toString(), date: s.date || undefined, publisher: s.publisher || undefined, host: url.hostname.replace(/^www\./, '') });
  }
  const literal = (value: unknown) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\\`*_{}\[\]()#!|~]/g, '\\$&');
  const markdown = list.map((s) => `[${s.n}] ${literal(s.title)}${s.publisher ? `，${literal(s.publisher)}` : ''}${s.date ? `，${literal(s.date)}` : ''}。<${s.url.replace(/</g, '%3C').replace(/>/g, '%3E')}>（访问于 ${literal(accessed)}）`).join('\n');
  return { sources: list, markdown, dropped: sources.length - list.length - problems.length, problems, hosts: [...new Set(list.map((s) => s.host))] };
}

// ---------- timeline ----------

export interface EventIn { date: string; title: string; detail?: string }

/** Sorts dated events, normalises partial dates and reports the largest gaps. Undated items are returned separately. */
export function buildTimeline(events: EventIn[]) {
  if (!Array.isArray(events)) throw new ToolError('TIMELINE_NOT_LIST', '事件必须是一个列表');
  const dated: (EventIn & { key: number; norm: string })[] = [];
  const undated: EventIn[] = [];
  for (const e of events) {
    // Years before 1000 (「960年」) are dated too: a history timeline would otherwise drop its earliest events.
    const m = String(e?.date ?? '').match(/^\s*(\d{3,4})(?:年|(?:[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?)?月?))?\s*$/);
    if (!m || !e?.title) { if (e?.title) undated.push(e); continue; }
    const y = Number(m[1]), mo = m[2] ? Number(m[2]) : 1, d = m[3] ? Number(m[3]) : 1;
    if (!calendarParts(y, mo, d)) { undated.push(e); continue; }
    const norm = `${y}${m[2] ? `-${String(mo).padStart(2, '0')}` : ''}${m[3] ? `-${String(d).padStart(2, '0')}` : ''}`;
    dated.push({ ...e, key: y * 10000 + mo * 100 + d, norm });
  }
  dated.sort((a, b) => a.key - b.key);
  const years = (k: number) => Math.floor(k / 10000) + ((Math.floor(k / 100) % 100) - 1) / 12;
  const gaps = dated.slice(1).map((e, i) => ({ after: dated[i].title, before: e.title, years: Math.round((years(e.key) - years(dated[i].key)) * 10) / 10 })).sort((a, b) => b.years - a.years).slice(0, 3);
  return { events: dated.map(({ key: _k, norm, ...e }) => ({ ...e, date: norm })), undated, span: dated.length ? `${dated[0].norm} – ${dated[dated.length - 1].norm}` : '', gaps };
}

/** Applies the existing wall-clock deadline and releases its timer when the tool settles. */
export async function withTimeout<T>(fn: () => T, ms = 3000): Promise<T> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([Promise.resolve().then(fn), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ToolError('TOOL_TIMEOUT', `工具运行超过 ${ms / 1000} 秒，请减少输入`)), ms); })]);
    if (Date.now() - started > ms) throw new ToolError('TOOL_TIMEOUT', `工具运行超过 ${ms / 1000} 秒，请减少输入`);
    return result;
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
