/**
 * 身体信号: where the last few days differ from the person's own baseline, and where body weight is heading.
 * Computed by code from the daily records; no model call.
 *
 * Population ranges say little about one person: a resting heart rate of 62 is normal in general and a warning for
 * someone whose own level is 52. So each metric is compared with the person's own recent history:
 * - baseline: the BASELINE_DAYS days before the recent window, at least MIN_BASELINE of them with a value;
 * - recent: the median of the last RECENT_DAYS days, at least 2 of them with a value;
 * - spread: 1.4826 × the median absolute deviation of the baseline, which a single odd day does not move (the mean
 *   absolute deviation is used when more than half of the baseline days are identical);
 * - a deviation is reported only at 2 spreads or more (`THRESHOLD`), and in which direction it points.
 * A raised resting heart rate together with a lowered heart-rate variability is reported as one combined signal: the
 * pair is the pattern that fatigue, stress and the start of an infection share (Buchheit 2014; Mishra et al. 2020).
 * This describes a change, never a diagnosis.
 *
 * Weight: scales fluctuate by a kilogram from water alone, so the trend is the least-squares slope over WEIGHT_DAYS
 * days (at least 6 measurements spanning 14 days), and it is called a change only when the slope is at least twice
 * its standard error; otherwise the weight is reported as holding steady.
 */
export interface SignalDay { day: string; restingHr?: number | null; hrv?: number | null; sleep?: number | null; steps?: number | null; weight?: number | null }
export type SignalMetric = 'restingHr' | 'hrv' | 'sleep' | 'steps';
export interface Deviation {
  metric: SignalMetric; state: 'insufficient' | 'normal' | 'worse' | 'better';
  baseline: number | null; recent: number | null; spread: number | null; z: number | null;
  baselineDays: number; recentDays: number;
}
export interface WeightTrend { state: 'insufficient' | 'steady' | 'rising' | 'falling'; perWeek: number | null; measurements: number; spanDays: number; from: number | null; to: number | null }
export interface Signals { deviations: Deviation[]; combined: 'strain' | null; weight: WeightTrend }

export const RECENT_DAYS = 3;
export const BASELINE_DAYS = 28;
export const MIN_BASELINE = 14;
export const THRESHOLD = 2;
export const WEIGHT_DAYS = 28;
/** Which direction is the unfavourable one. */
const worseWhen: Record<SignalMetric, 'up' | 'down'> = { restingHr: 'up', hrv: 'down', sleep: 'down', steps: 'down' };
export const signalMetrics = Object.keys(worseWhen) as SignalMetric[];

const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const median = (v: number[]) => { const s = v.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

/** Robust spread of a baseline; null when the values do not vary at all. */
export function spreadOf(values: number[]): number | null {
  const m = median(values);
  const mad = median(values.map((v) => Math.abs(v - m)));
  if (mad > 0) return 1.4826 * mad;
  const meanAbs = values.reduce((s, v) => s + Math.abs(v - m), 0) / values.length;
  return meanAbs > 0 ? 1.2533 * meanAbs : null;
}

/** `days` must be in calendar order, oldest first, one entry per day, ending on the last complete day. */
export function deviation(days: SignalDay[], metric: SignalMetric): Deviation {
  const recentValues = days.slice(-RECENT_DAYS).map((d) => d[metric]).filter(ok);
  const baseValues = days.slice(-(RECENT_DAYS + BASELINE_DAYS), -RECENT_DAYS).map((d) => d[metric]).filter(ok);
  const out: Deviation = { metric, state: 'insufficient', baseline: null, recent: null, spread: null, z: null, baselineDays: baseValues.length, recentDays: recentValues.length };
  if (baseValues.length < MIN_BASELINE || recentValues.length < 2) return out;
  const baseline = median(baseValues), recent = median(recentValues);
  const spread = spreadOf(baseValues);
  const digits = metric === 'steps' ? 0 : 1;
  out.baseline = round(baseline, digits); out.recent = round(recent, digits);
  // A baseline with no variation at all cannot say how unusual a difference is.
  if (spread == null) { out.state = 'normal'; return out; }
  const z = (recent - baseline) / spread;
  out.spread = round(spread, 2); out.z = round(z, 2);
  if (Math.abs(z) < THRESHOLD) out.state = 'normal';
  else out.state = (z > 0 ? 'up' : 'down') === worseWhen[metric] ? 'worse' : 'better';
  return out;
}

export function weightTrend(days: SignalDay[]): WeightTrend {
  const window = days.slice(-WEIGHT_DAYS);
  const points = window.map((d, i) => ({ x: i, y: d.weight })).filter((p): p is { x: number; y: number } => ok(p.y));
  const span = points.length ? points[points.length - 1].x - points[0].x : 0;
  const out: WeightTrend = { state: 'insufficient', perWeek: null, measurements: points.length, spanDays: span, from: null, to: null };
  if (points.length < 6 || span < 13) return out;
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n, my = points.reduce((s, p) => s + p.y, 0) / n;
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const slope = points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx;
  const residual = points.reduce((s, p) => s + (p.y - (my + slope * (p.x - mx))) ** 2, 0);
  const se = Math.sqrt(residual / (n - 2) / sxx);
  // Fitted values at the first and last measurement, so one heavy morning does not set the endpoints.
  out.from = round(my + slope * (points[0].x - mx)); out.to = round(my + slope * (points[n - 1].x - mx));
  out.perWeek = round(slope * 7, 2);
  out.state = se > 0 && Math.abs(slope) < 2 * se ? 'steady' : slope === 0 ? 'steady' : slope > 0 ? 'rising' : 'falling';
  return out;
}

export function bodySignals(days: SignalDay[]): Signals {
  const deviations = signalMetrics.map((m) => deviation(days, m));
  const state = (m: SignalMetric) => deviations.find((d) => d.metric === m)!.state;
  return { deviations, combined: state('restingHr') === 'worse' && state('hrv') === 'worse' ? 'strain' : null, weight: weightTrend(days) };
}

const label: Record<SignalMetric, [string, string]> = { restingHr: ['静息心率', '次/分'], hrv: ['心率变异性', '毫秒'], sleep: ['睡眠', '小时'], steps: ['步数', '步'] };
/** Plain text for the chat agent: every number here was computed by code. */
export function signalsText(s: Signals): string {
  const lines = s.deviations.filter((d) => d.state !== 'insufficient').map((d) => `- ${label[d.metric][0]}：最近 ${RECENT_DAYS} 天 ${d.recent}${label[d.metric][1]}，本人此前 ${BASELINE_DAYS} 天的基线 ${d.baseline}${label[d.metric][1]}，${d.state === 'normal' ? '在本人正常波动范围内' : d.state === 'worse' ? '明显偏离基线（不利方向）' : '明显偏离基线（有利方向）'}`);
  const missing = s.deviations.filter((d) => d.state === 'insufficient').map((d) => label[d.metric][0]);
  if (s.combined) lines.push('- 静息心率升高和心率变异性下降同时出现：常见于疲劳、压力大、睡眠不足或感染初期；这是变化的描述，不是诊断。');
  const w = s.weight;
  if (w.state !== 'insufficient') lines.push(`- 体重趋势（${w.measurements} 次测量）：${w.state === 'steady' ? '基本持平' : `${w.state === 'rising' ? '上升' : '下降'}，每周约 ${Math.abs(w.perWeek!)} 公斤`}（拟合值从 ${w.from} 到 ${w.to} 公斤）`);
  return `身体信号（由代码对照本人基线计算，数字以此为准）：\n${lines.join('\n') || '记录不足，无法判断'}${missing.length ? `\n记录不足、无法对照基线的指标：${missing.join('、')}` : ''}`;
}

/**
 * 睡眠欠账: how much less than the person's own sleep target they slept over the last 7 nights, in hours. Nights
 * above the target pay earlier shortfalls back, so the figure is the net shortfall and never negative. It is given
 * only with at least 5 recorded nights; a missing night is unknown, not zero sleep. Below one hour it is reported as
 * none: a difference that small is within what the records can resolve.
 */
export interface SleepDebt { state: 'insufficient' | 'none' | 'debt'; nights: number; target: number | null; average: number | null; debtHours: number | null; shortest: number | null; repayNights: number | null }
export const DEBT_NIGHTS = 7;
export function sleepDebt(days: SignalDay[], target: number | null | undefined): SleepDebt {
  const values = days.slice(-DEBT_NIGHTS).map((d) => d.sleep).filter(ok);
  const out: SleepDebt = { state: 'insufficient', nights: values.length, target: ok(target) ? target : null, average: null, debtHours: null, shortest: null, repayNights: null };
  if (!ok(target) || values.length < 5) return out;
  const debt = Math.max(0, values.reduce((s, h) => s + (target - h), 0));
  out.average = round(values.reduce((s, h) => s + h, 0) / values.length);
  out.shortest = round(Math.min(...values));
  out.debtHours = round(debt);
  out.state = debt >= 1 ? 'debt' : 'none';
  // Paid back at one extra hour a night, the pace at which a schedule can realistically move.
  // One extra hour a night, so the count is the debt in hours; it used to be capped at 7, which told someone 28 hours
  // short that a week would do (review, 2026-11-17).
  out.repayNights = out.state === 'debt' ? Math.ceil(debt) : null;
  return out;
}

/**
 * 蛋白质: on the days of the last 7 that have a meal record with protein, how many reached the person's own daily
 * target and how far the average is from it. Days without a record are not counted as zero. At least 4 recorded days.
 */
export interface ProteinGap { state: 'insufficient' | 'ok' | 'low'; days: number; target: number | null; average: number | null; daysMet: number | null; shortPerDay: number | null }
export function proteinGap(daily: (number | null | undefined)[], target: number | null | undefined): ProteinGap {
  const values = daily.slice(-7).filter(ok);
  const out: ProteinGap = { state: 'insufficient', days: values.length, target: ok(target) ? Math.round(target) : null, average: null, daysMet: null, shortPerDay: null };
  if (!ok(target) || values.length < 4) return out;
  const average = values.reduce((s, v) => s + v, 0) / values.length;
  out.average = Math.round(average);
  out.daysMet = values.filter((v) => v >= target).length;
  out.shortPerDay = Math.max(0, Math.round(target - average));
  // Low when the target was missed on most recorded days and the average is below it too.
  out.state = out.daysMet * 2 < values.length && average < target ? 'low' : 'ok';
  return out;
}
