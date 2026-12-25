/**
 * 事前验证 (pre-mortem; Klein 2007, after Mitchell, Russo & Pennington 1989 on prospective hindsight): assume the chosen
 * path has already failed a year from now and name the most likely causes. Each cause must come with an early signal
 * that can be observed, and a stop line with a number in it, so that the condition for changing course is derived from
 * how it would fail instead of being invented. Code keeps only causes with a signal and marks stop lines without a
 * number as not measurable; it never makes one up.
 */
export interface Premortem { cause: string; signal: string; stopLine: string; measurable: boolean }

export const premortemItems = {
  type: 'object', required: ['cause', 'signal', 'stopLine'],
  properties: {
    cause: { type: 'string', description: '假设一年后这条路已经失败：最可能的一个原因，具体到这个人的处境' },
    signal: { type: 'string', description: '这个原因正在发生时，最早能观察到的信号（什么时候、看什么）' },
    stopLine: { type: 'string', description: '止损线：什么指标在什么期限内低于或高于多少就停止或换方向，必须带数字' },
  },
};

const hasNumber = /[0-9０-９一二两三四五六七八九十百千万]/;
const clip = (x: unknown, n: number) => (typeof x === 'string' ? x.trim().slice(0, n) : '');

/** At most 3 causes, each with a signal; a stop line without a number is kept as text but marked not measurable. */
export function settlePremortem(raw: unknown): Premortem[] {
  if (!Array.isArray(raw)) return [];
  const out: Premortem[] = [];
  for (const r of raw) {
    const cause = clip(r?.cause, 200), signal = clip(r?.signal, 200), stopLine = clip(r?.stopLine, 200);
    if (!cause || !signal) continue;
    if (out.some((o) => o.cause === cause)) continue;
    out.push({ cause, signal, stopLine, measurable: Boolean(stopLine) && hasNumber.test(stopLine) });
    if (out.length === 3) break;
  }
  return out;
}

/** The measurable stop lines, as one condition text for the 判断簿 or an answer's 改判条件. */
export function premortemConditions(list: Premortem[]) {
  return list.filter((p) => p.measurable).map((p) => p.stopLine).join('；');
}
