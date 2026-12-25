/**
 * 决策计算: the arithmetic of a decision done by code, so a recommendation can be re-computed and checked.
 *
 * The model supplies only inputs, each with where it came from (a reality-check entry, the person's own words, or
 * 「估计」). Code then:
 * - starts every success probability from a reference class (outside view, Kahneman & Lovallo 1993; Flyvbjerg 2008)
 *   and updates it with explicit likelihood ratios in odds form, one visible step per piece of evidence;
 * - computes expected value from today on (spent costs are not an input: Arkes & Blumer 1985), the result if it fails,
 *   and whether the maximum loss exceeds what the person can bear;
 * - removes options that another option beats or ties on every axis (dominance);
 * - finds the flip point: the success probability at which the runner-up becomes better, which is where the decision
 *   should be rechecked;
 * - checks that the model's recommendation matches the computation, or that it gives a reason that the numbers do not
 *   capture.
 */

import type { Premortem } from './premortem.js';

export interface CalcSource { source: string }
export interface Prior { referenceClass: string; rate: number; source: string }
export interface Likelihood { fact: string; ratio: number; source: string }
export interface OptionInput {
  name: string;
  /** Base rate of the closest reference class; null when none was found (the estimate is then marked as such). */
  prior: Prior | null;
  /** Used only when there is no prior: the model's own estimate, shown as unanchored. */
  guess?: number;
  evidence: Likelihood[];
  /** Results from today on, in `unit`, net of nothing: costs are given separately. */
  success: number;
  middle: number;
  failure: number;
  /** Share of the not-success cases that end in the middle outcome (0-1). */
  middleShare: number;
  /** Cost still to be paid from today on, in `unit`. */
  cost: number;
  /** Largest loss this option can cause, in `unit`, as a positive number. */
  maxLoss: number;
  reversible: boolean;
  /** Months until the first signal of whether it is working. */
  signalMonths: number;
}
export interface CalcInput {
  unit: string;
  /** Largest loss the person can bear, in `unit`; null when unknown. */
  tolerance: number | null;
  options: OptionInput[];
  /** The option the written answer recommends, and why when it differs from the numbers. */
  pick: string;
  override?: string;
}

export interface Step { label: string; odds: number; probability: number; source: string }
export interface OptionResult {
  name: string;
  probability: number;
  anchored: boolean;
  steps: Step[];
  ev: number;
  ifFails: number;
  maxLoss: number;
  bearable: boolean | null;
  reversible: boolean;
  signalMonths: number;
  dominatedBy: string | null;
}
export interface CalcResult {
  unit: string;
  tolerance: number | null;
  options: OptionResult[];
  best: string | null;
  runnerUp: string | null;
  /** Success probability of the best option below which the runner-up is better; null when no such point exists. */
  flip: { option: string; threshold: number; current: number; close: boolean } | null;
  pick: string;
  consistent: boolean;
  /** Plain statements of what is weak in the inputs or the recommendation. */
  warnings: string[];
  /** Pre-mortem of the computed best option (premortem.ts); its stop lines are the conditions to change course. */
  premortem?: Premortem[];
}

/** Likelihood ratios beyond this range claim evidence far stronger than anything in a chat-sized reality check. */
export const LR_MIN = 0.2;
export const LR_MAX = 5;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const finite = (x: unknown, fallback = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : fallback);
const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

/** Prior rate → odds, times each likelihood ratio → probability, with every step kept for display. */
export function updateProbability(o: Pick<OptionInput, 'prior' | 'guess' | 'evidence'>): { probability: number; anchored: boolean; steps: Step[]; clamped: string[] } {
  const anchored = Boolean(o.prior && Number.isFinite(o.prior.rate) && o.prior.rate > 0 && o.prior.rate < 1);
  const start = anchored ? o.prior!.rate : clamp(finite(o.guess, 0.5), 0.01, 0.99);
  let odds = start / (1 - start);
  const steps: Step[] = [{ label: anchored ? `参照类「${o.prior!.referenceClass}」` : '没有参照类，模型估计', odds: round(odds), probability: round(start), source: anchored ? o.prior!.source : '估计' }];
  const clamped: string[] = [];
  // A non-array evidence field threw here; a ratio of 0 or below means the fact (nearly) rules success out, the strongest
  // evidence, so it is clamped to LR_MIN and reported like any other out-of-range ratio instead of being dropped.
  for (const e of Array.isArray(o.evidence) ? o.evidence : []) {
    const raw = finite(e?.ratio, 1);
    const ratio = clamp(raw, LR_MIN, LR_MAX);
    if (ratio !== raw) clamped.push(e.fact);
    odds *= ratio;
    steps.push({ label: `${e.fact}（×${round(ratio, 2)}）`, odds: round(odds), probability: round(odds / (1 + odds)), source: e.source });
  }
  return { probability: odds / (1 + odds), anchored, steps, clamped };
}

// Model output may carry null or text for amounts; non-numbers count as 0 instead of turning results into NaN.
const notSuccess = (o: OptionInput) => { const m = clamp(finite(o.middleShare, 0.5), 0, 1); return m * finite(o.middle) + (1 - m) * finite(o.failure); };
export const expectedValue = (o: OptionInput, p: number) => p * finite(o.success) + (1 - p) * notSuccess(o) - finite(o.cost);

/** A beats B when it is no worse on value, on the bad case, on maximum loss and on reversibility, and better on one. */
export function dominates(a: OptionResult, b: OptionResult) {
  const noWorse = a.ev >= b.ev && a.ifFails >= b.ifFails && a.maxLoss <= b.maxLoss && (a.reversible || !b.reversible);
  const better = a.ev > b.ev || a.ifFails > b.ifFails || a.maxLoss < b.maxLoss || (a.reversible && !b.reversible);
  return noWorse && better;
}

const norm = (x: string) => String(x ?? '').replace(/\s/g, '');
/**
 * The option a name refers to: an exact match (ignoring spaces) first, then the only option that contains it or is
 * contained in it. With 「辞职创业」 and 「创业」, a pick of 「创业」 must not land on 「辞职创业」 (code review, 2026-11-14).
 */
export function matchOption<T extends { name: string }>(options: T[], name: string): T | undefined {
  const n = norm(name);
  if (!n) return undefined;
  const exact = options.find((o) => norm(o.name) === n);
  if (exact) return exact;
  const loose = options.filter((o) => norm(o.name).includes(n) || n.includes(norm(o.name)));
  return loose.length === 1 ? loose[0] : undefined;
}

export function computeDecision(input: CalcInput): CalcResult {
  const warnings: string[] = [];
  const tolerance = input.tolerance === null || !Number.isFinite(input.tolerance) ? null : Math.abs(input.tolerance);
  const options = input.options.filter((o) => o?.name).slice(0, 6);
  const results: OptionResult[] = options.map((o) => {
    const u = updateProbability(o);
    if (!u.anchored) warnings.push(`「${o.name}」没有找到同类整体的成功率，概率是估计，不是从参照类出发的。`);
    if (u.clamped.length) warnings.push(`「${o.name}」有证据的作用被说得过强，已按最多 ${LR_MAX} 倍、最少 ${LR_MIN} 倍计算：${u.clamped.join('；')}`);
    const ev = expectedValue(o, u.probability);
    // The maximum loss can never be smaller than the loss in the fail case; a real run had 25 against −36 and the answer
    // itself had to point out the mismatch (2026-11-14). Code takes the larger and says so.
    const stated = Math.abs(finite(o.maxLoss));
    const failLoss = Math.max(0, -(finite(o.failure) - finite(o.cost)));
    const maxLoss = Math.max(stated, failLoss);
    if (maxLoss > stated) warnings.push(`「${o.name}」写的最大损失（${stated}${input.unit}）小于失败时的损失（${round(failLoss, 2)}${input.unit}），已按 ${round(failLoss, 2)}${input.unit} 计算。`);
    return { name: o.name, probability: round(u.probability), anchored: u.anchored, steps: u.steps, ev: round(ev, 2), ifFails: round(finite(o.failure) - finite(o.cost), 2), maxLoss, bearable: tolerance === null ? null : maxLoss <= tolerance, reversible: Boolean(o.reversible), signalMonths: finite(o.signalMonths), dominatedBy: null };
  });
  for (const r of results) r.dominatedBy = results.find((other) => other !== r && dominates(other, r))?.name ?? null;
  if (tolerance === null) warnings.push('不知道最多能承受多少损失，没有按承受线筛选方案。');
  // Candidates: not dominated and bearable. When nothing is bearable, say so instead of picking the least bad silently.
  const live = results.filter((r) => !r.dominatedBy);
  const bearable = live.filter((r) => r.bearable !== false);
  if (live.length && !bearable.length) warnings.push('每个方案的最大损失都超过了能承受的范围：先降低投入或找能反悔的做法，再做决定。');
  const pool = (bearable.length ? bearable : live).slice().sort((a, b) => b.ev - a.ev || b.ifFails - a.ifFails || Number(b.reversible) - Number(a.reversible));
  const best = pool[0] ?? null;
  const runnerUp = pool[1] ?? null;
  let flip: CalcResult['flip'] = null;
  if (best && runnerUp) {
    const o = options.find((x) => x.name === best.name)!;
    const span = finite(o.success) - notSuccess(o);
    if (span > 0) {
      // p·S + (1−p)·N − cost = EV(runner-up)  ⇒  p = (EV_r + cost − N) / (S − N)
      const threshold = (runnerUp.ev + finite(o.cost) - notSuccess(o)) / span;
      if (threshold > 0 && threshold < 1) flip = { option: best.name, threshold: round(threshold), current: best.probability, close: Math.abs(best.probability - threshold) < 0.1 };
    }
  }
  if (flip?.close) warnings.push(`「${flip.option}」的成功率只要从 ${pct(flip.current)} 降到 ${pct(flip.threshold)}，「${runnerUp!.name}」就更好：结论离翻转很近，先验证这个概率再投入。`);
  const base: CalcResult = { unit: input.unit, tolerance, options: results, best: best?.name ?? null, runnerUp: runnerUp?.name ?? null, flip, pick: '', consistent: true, warnings };
  // The calculation is made before the answer exists: with no pick yet there is nothing to compare.
  return input.pick?.trim() ? settlePick(base, input.pick, input.override) : base;
}

/**
 * Compares the recommendation with the computation once it is known. Pick-related warnings from an earlier settle are
 * replaced, so a result can be settled again after a rewrite.
 */
export function settlePick(calc: CalcResult, pick: string, override?: string): CalcResult {
  const warnings = calc.warnings.filter((w) => !w.startsWith(PICK_MISMATCH) && !w.startsWith(PICK_DOMINATED));
  const row = matchOption(calc.options, pick);
  const consistent = !calc.best || (row ? row.name === calc.best : false) || Boolean(override?.trim());
  if (!consistent) warnings.push(`${PICK_MISMATCH}「${pick || '（未写）'}」，但计算结果是「${calc.best}」更好，回答也没有说明数字之外的理由。`);
  if (row?.dominatedBy) warnings.push(`${PICK_DOMINATED}「${row.name}」在收益、坏情况、最大损失和能否反悔上都不如「${row.dominatedBy}」。`);
  return { ...calc, pick: row?.name ?? pick, consistent, warnings };
}
const PICK_MISMATCH = '回答推荐';
const PICK_DOMINATED = '推荐的';

export const pct = (p: number) => `${Math.round(p * 1000) / 10}%`;

/** The computation as text for the answering model, which must not contradict it. */
export function calcContext(r: CalcResult) {
  const lines = r.options.map((o) => `- ${o.name}：成功概率 ${pct(o.probability)}（${o.steps.map((s) => `${s.label}→${pct(s.probability)}`).join('，')}）；期望值 ${o.ev}${r.unit}；失败时 ${o.ifFails}${r.unit}；最大损失 ${o.maxLoss}${r.unit}${o.bearable === false ? '（超过承受线）' : ''}；${o.reversible ? '能反悔' : '不能反悔'}；${o.signalMonths} 个月见信号${o.dominatedBy ? `；被「${o.dominatedBy}」全面压过` : ''}`);
  return `## 决策计算（由代码算出，回答不能与之矛盾）
${lines.join('\n')}
${r.premortem?.length ? `事前验证（假设「${r.best}」一年后失败了）：\n${r.premortem.map((p) => `- ${p.cause}；早期信号：${p.signal}；止损线：${p.stopLine || '（没有可量化的止损线）'}`).join('\n')}\n回答的改判条件和止损线从这里的止损线中选，不要另外编。\n` : ''}计算推荐：${r.best ?? '无'}${r.flip ? `；翻转点：「${r.flip.option}」成功率低于 ${pct(r.flip.threshold)} 时改选「${r.runnerUp}」，把它写成改判条件` : ''}
${r.warnings.length ? `需要在回答里如实说明：${r.warnings.join(' ')}` : ''}
推荐的方案和计算不一致时，必须写出数字没有体现的理由。`;
}
