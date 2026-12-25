/**
 * 自己做对照实验: a relation found in the person's records (patterns.ts) is a correlation. To learn whether changing one
 * thing changes the other for this person, they run a short experiment: for N days keep x at or above a target, then
 * compare y on those days with y over the 28 days before the start. Everything here is computed by code.
 *
 * Rules, so the result is not over-read:
 * - only experiment days on which the target was actually kept count (adherence), and at least MIN_KEPT of them;
 * - the baseline needs at least MIN_BASE days with y recorded;
 * - the difference of means is tested with a permutation test (no distribution assumed, deterministic seed);
 * - 「有效」 needs p < 0.05 and the change in the expected direction; 「没看出差别」 otherwise; both are results;
 * - the result always carries the caveats a single-person before/after test has: other things changed too, and an
 *   extreme baseline tends to move back toward normal by itself (regression to the mean).
 */
import type { DayValues, Metric } from './patterns.js';

export interface Experiment { id: string; x: Metric; y: Metric; lag: 0 | 1; target: number; start: string; days: number; createdAt: string }
export interface ExperimentResult {
  state: 'running' | 'insufficient' | 'effective' | 'no_difference';
  dayOf: number; kept: number; keptNeeded: number; baselineDays: number;
  during: number | null; before: number | null; change: number | null; p: number | null;
  caveat: string;
}

export const MIN_KEPT = 5;
export const MIN_BASE = 10;
export const BASELINE_DAYS = 28;
const CAVEAT = '这是你自己前后两段时间的对比：期间其他事情也可能变了，而且之前特别差的状态本来就容易往回升。想更确定，过一段时间再做一次。';

const add = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function rng(seed: number) {
  return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Two-sided permutation p-value for a difference in means between two groups. */
export function diffP(a: number[], b: number[], rounds = 4000, seed = 20261117): number {
  const observed = Math.abs(mean(a) - mean(b));
  const all = [...a, ...b];
  const next = rng(seed);
  let extreme = 0;
  for (let r = 0; r < rounds; r++) {
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    if (Math.abs(mean(all.slice(0, a.length)) - mean(all.slice(a.length))) >= observed - 1e-12) extreme++;
  }
  return (extreme + 1) / (rounds + 1);
}

/** `days` covers at least the baseline and the experiment window; `today` limits the experiment to finished days. */
export function evaluateExperiment(e: Experiment, days: DayValues[], today: string, better: 'up' | 'down' = 'up'): ExperimentResult {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const yOn = (day: string) => byDay.get(e.lag ? add(day, 1) : day)?.[e.y];
  const end = add(e.start, e.days - 1);
  const lastDone = add(today, -1) < end ? add(today, -1) : end;
  const dayOf = Math.max(0, Math.min(e.days, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${e.start}T00:00:00Z`)) / 86_400_000)));
  const during: number[] = [];
  let kept = 0;
  for (let d = e.start; d <= lastDone; d = add(d, 1)) {
    const x = byDay.get(d)?.[e.x];
    if (!ok(x) || x < e.target) continue;
    kept++;
    const y = yOn(d);
    if (ok(y)) during.push(y);
  }
  const before: number[] = [];
  for (let d = add(e.start, -BASELINE_DAYS); d < e.start; d = add(d, 1)) { const y = yOn(d); if (ok(y)) before.push(y); }
  const base: ExperimentResult = { state: 'running', dayOf, kept, keptNeeded: MIN_KEPT, baselineDays: before.length, during: during.length ? round(mean(during)) : null, before: before.length ? round(mean(before)) : null, change: null, p: null, caveat: CAVEAT };
  const finished = today > end;
  if (!finished) return base;
  if (during.length < MIN_KEPT || before.length < MIN_BASE) return { ...base, state: 'insufficient' };
  const change = mean(during) - mean(before);
  const p = diffP(during, before);
  const right = better === 'up' ? change > 0 : change < 0;
  return { ...base, change: round(change), p: round(p, 4), state: p < 0.05 && right ? 'effective' : 'no_difference' };
}
