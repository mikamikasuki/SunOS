/**
 * 非对称机会: options ranked by limited downside and large upside, then by how crowded they are, from the numbers each
 * option states. Pure code, so the ranking can be checked and does not depend on a model's overall score.
 * - ratio = upside ÷ maximum loss; an upside without a stated basis counts as 0; an unknown maximum loss gives no ratio
 *   (the option cannot be called asymmetric) and is ranked last.
 * - A maximum loss of 0 with an upside is the best case and ranks first.
 */
export interface PayoffOption {
  name: string;
  crowding?: { level: '拥挤' | '一般' | '空白' };
  payoff?: { maxLoss: number | null; upside: number | null; upsideBasis: string; smallestTest: string; testCost: number | null };
}
export interface PayoffRow { name: string; maxLoss: number | null; upside: number; ratio: number | null; crowd: string; test: string; testCost: number | null; notes: string[] }

const crowdRank: Record<string, number> = { 空白: 0, 一般: 1, 拥挤: 2 };

export function payoffTable(options: PayoffOption[]): PayoffRow[] | null {
  const stated = options.filter((o) => o.payoff);
  if (stated.length < 2) return null;
  const rows = stated.map((o) => {
    const p = o.payoff!;
    const notes: string[] = [];
    const basis = Boolean(p.upsideBasis?.trim());
    const upside = basis && typeof p.upside === 'number' && Number.isFinite(p.upside) && p.upside > 0 ? p.upside : 0;
    if (!basis && p.upside) notes.push('上行收益没有依据，按 0 计');
    const maxLoss = typeof p.maxLoss === 'number' && Number.isFinite(p.maxLoss) ? Math.abs(p.maxLoss) : null;
    if (maxLoss === null) notes.push('说不清最大损失，不能算非对称');
    // A real map put 0 for options that cost evenings or weekends (2026-11-14): time is a cost too.
    if (maxLoss === 0) notes.push('最大损失写成 0：投入的时间也是成本，按你的时薪估一下');
    const ratio = maxLoss === null ? null : maxLoss === 0 ? (upside > 0 ? Infinity : 0) : Math.round((upside / maxLoss) * 10) / 10;
    const testCost = typeof p.testCost === 'number' && Number.isFinite(p.testCost) ? p.testCost : null;
    if (testCost !== null && maxLoss !== null && testCost > maxLoss) notes.push('最小验证比最大损失还贵，验证方式要换');
    return { name: o.name, maxLoss, upside, ratio, crowd: o.crowding?.level ?? '', test: p.smallestTest?.trim() ?? '', testCost, notes };
  });
  return rows.sort((a, b) => {
    if (a.ratio === null || b.ratio === null) return a.ratio === null ? (b.ratio === null ? 0 : 1) : -1;
    return b.ratio - a.ratio || (crowdRank[a.crowd] ?? 1) - (crowdRank[b.crowd] ?? 1);
  });
}

/** True when no option has an upside backed by a basis: there is nothing to rank yet, only tests to run. */
export const noBackedUpside = (rows: PayoffRow[]) => rows.every((r) => r.upside === 0);

/** The smallest tests, cheapest first (unknown cost last): what to do when the payoffs cannot be compared yet. */
export function testsFirst(rows: PayoffRow[]) {
  return rows.filter((r) => r.test).sort((a, b) => (a.testCost ?? Infinity) - (b.testCost ?? Infinity));
}
