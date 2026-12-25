/**
 * 六律 warnings for a set of options on a 方案对比 page, from the fields each option states (trend, crowding, accrues,
 * mainstream). Pure code: the same input always gives the same warnings, so they can be tested and trusted.
 */
export interface LawOption {
  name: string;
  trend?: { direction: '增长' | '平稳' | '萎缩' | '不确定'; why: string };
  crowding?: { level: '拥挤' | '一般' | '空白'; figure: string; edge: string };
  accrues?: string;
  mainstream?: boolean;
}
export interface OptionLawFlag { option: string | null; law: 'trend' | 'value' | 'crowd' | 'consensus'; text: string }

/** `top` is the option the page currently ranks first (personal pick or highest score), checked more strictly. */
export function optionLawFlags(options: LawOption[], top?: string | null): OptionLawFlag[] {
  const flags: OptionLawFlag[] = [];
  const stated = options.filter((o) => o.trend || o.crowding || o.accrues !== undefined || o.mainstream !== undefined);
  if (!stated.length) return flags;
  for (const o of stated) {
    const isTop = top != null && o.name === top;
    if (o.trend?.direction === '萎缩') flags.push({ option: o.name, law: 'trend', text: `「${o.name}」所在方向在萎缩（${o.trend.why || '没有写依据'}）${isTop ? '，却排在第一：除非是短期套利或细分缺口，并且想好了什么时候退出，否则不要逆势投入' : '：选它要有逆势的理由和退出时间'}。` });
    if (o.crowding?.level === '拥挤' && !o.crowding.edge?.trim()) flags.push({ option: o.name, law: 'crowd', text: `「${o.name}」很拥挤${o.crowding.figure ? `（${o.crowding.figure}）` : ''}，又说不出凭什么不同：要么先找到差异点，要么换一个不那么挤的战场。` });
    if (o.accrues !== undefined && !o.accrues.trim()) flags.push({ option: o.name, law: 'value', text: `「${o.name}」做完不会积累下技能、作品或资产，是纯消耗${isTop ? '，不应排第一' : ''}。` });
  }
  const marked = stated.filter((o) => o.mainstream !== undefined);
  if (marked.length >= 2 && marked.every((o) => o.mainstream)) flags.push({ option: null, law: 'consensus', text: '这些方案全是大多数人默认会走的路：至少再想一条不随大流、但有依据的路径，再决定。' });
  return flags;
}
