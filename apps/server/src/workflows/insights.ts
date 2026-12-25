/**
 * Summaries computed by code from the person's own records, for flows that need no model: where the week's finished
 * work went (复利 / 维护 / 消耗), how this month's money compares with the month before, and which map conclusions are
 * past their date. Each returns { items, text, count }, where `count` is the number of things worth a message, so a
 * flow can stay silent when there is nothing to say.
 */
import { taskValue, type TaskValue } from '../routes/tasks.js';
import { mapFreshness } from '../maps/freshness.js';

export interface Summary<T> { items: T[]; text: string; count: number }

// ---------- 复利周报 ----------

export interface DoneTask { title: string; map_id: string | null; kind: string | null; meta: Record<string, any> | null; completed_at: string }
export interface ValueWeek { total: number; counts: Record<TaskValue | 'unclassified', number>; previous: { total: number; compound: number }; consume: string[]; unclassified: string[] }

const share = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);

/** `done` holds the last 14 days of finished to-dos; the last 7 days are this week, the 7 before are the comparison. */
export function valueWeek(done: DoneTask[], now = new Date()): Summary<ValueWeek> {
  const cut = now.getTime() - 7 * 86_400_000;
  const week = done.filter((t) => Date.parse(t.completed_at) > cut);
  const before = done.filter((t) => Date.parse(t.completed_at) <= cut);
  const counts: ValueWeek['counts'] = { compound: 0, maintain: 0, consume: 0, unclassified: 0 };
  const consume: string[] = [], unclassified: string[] = [];
  for (const t of week) {
    const v = taskValue({ map_id: t.map_id, kind: t.kind ?? 'todo', meta: t.meta ?? {} } as any).value;
    counts[v ?? 'unclassified']++;
    if (v === 'consume') consume.push(t.title);
    if (!v) unclassified.push(t.title);
  }
  const previous = { total: before.length, compound: before.filter((t) => taskValue({ map_id: t.map_id, kind: t.kind ?? 'todo', meta: t.meta ?? {} } as any).value === 'compound').length };
  const value: ValueWeek = { total: week.length, counts, previous, consume: consume.slice(0, 8), unclassified: unclassified.slice(0, 8) };
  if (!week.length) return { items: [value], text: '这一周没有完成的待办。', count: 0 };
  const lines = [
    `这一周完成 ${week.length} 件：复利 ${counts.compound}（${share(counts.compound, week.length)}%），维护 ${counts.maintain}，消耗 ${counts.consume}，未分类 ${counts.unclassified}。`,
    previous.total ? `上一周完成 ${previous.total} 件，复利 ${previous.compound}（${share(previous.compound, previous.total)}%）。` : '',
    counts.consume > counts.compound ? `消耗多于复利：下周从下面这些里挑一件不做或少做，把时间换给一件会积累下东西的事。` : '',
    consume.length ? `消耗类：${consume.slice(0, 8).join('、')}` : '',
    unclassified.length ? `还没分类的（在待办的「更多」里可以标）：${unclassified.slice(0, 8).join('、')}` : '',
  ].filter(Boolean);
  return { items: [value], text: lines.join('\n'), count: 1 };
}

// ---------- 每月钱的体检 ----------

export interface MoneyEntry { entry_date: string; data: Record<string, any> | null }
export interface CategoryChange { category: string; now: number; before: number; change: number }
export interface MoneyMonth { now: { spend: number; save: number; invest: number; income: number }; before: { spend: number; save: number; invest: number; income: number }; keepRate: number | null; changes: CategoryChange[]; invalid: number }

const amountOf = (d: Record<string, any> | null) => { const n = Number(d?.amount); return Number.isFinite(n) && n > 0 && n < 1e12 ? n : null; };
const round = (n: number) => Math.round(n * 100) / 100;

/** `entries` are the last 60 days of money records; the last 30 days are compared with the 30 before. */
export function moneyMonth(entries: MoneyEntry[], today: string): Summary<MoneyMonth> {
  const cut = new Date(`${today}T00:00:00Z`); cut.setUTCDate(cut.getUTCDate() - 29);
  const cutDay = cut.toISOString().slice(0, 10);
  // Income is a valid record (journal.ts accepts it); it is summed on its own and was miscounted as invalid before.
  const empty = () => ({ spend: 0, save: 0, invest: 0, income: 0 });
  const now = empty(), before = empty();
  const cats = new Map<string, { now: number; before: number }>();
  let invalid = 0;
  for (const e of entries) {
    const amount = amountOf(e.data);
    const dir = e.data?.direction as keyof ReturnType<typeof empty> | undefined;
    if (amount === null || !dir || !['spend', 'save', 'invest', 'income'].includes(dir)) { invalid++; continue; }
    const recent = e.entry_date >= cutDay;
    (recent ? now : before)[dir] += amount;
    if (dir === 'spend') {
      const key = String(e.data?.category ?? '').trim() || '未分类';
      const c = cats.get(key) ?? { now: 0, before: 0 };
      if (recent) c.now += amount; else c.before += amount;
      cats.set(key, c);
    }
  }
  for (const k of Object.keys(now) as (keyof typeof now)[]) { now[k] = round(now[k]); before[k] = round(before[k]); }
  const inflow = now.spend + now.save + now.invest;
  const keepRate = inflow > 0 ? Math.round(((now.save + now.invest) / inflow) * 100) : null;
  // Rising categories first: a category up by a lot in money terms is where this month went differently.
  const changes = [...cats].map(([category, c]) => ({ category, now: round(c.now), before: round(c.before), change: round(c.now - c.before) })).sort((a, b) => b.change - a.change).slice(0, 5);
  const value: MoneyMonth = { now, before, keepRate, changes, invalid };
  if (!inflow && !now.income && !before.spend && !before.save && !before.invest && !before.income) return { items: [value], text: '最近两个月没有记账。', count: 0 };
  const lines = [
    `最近 30 天：${now.income ? `收入 ${now.income} 元，` : ''}花掉 ${now.spend} 元，攒下 ${now.save} 元，定投 ${now.invest} 元${keepRate !== null ? `；留下来的钱占 ${keepRate}%` : ''}。`,
    `再往前 30 天：${before.income ? `收入 ${before.income} 元，` : ''}花掉 ${before.spend} 元，攒下 ${before.save} 元，定投 ${before.invest} 元。`,
    ...changes.filter((c) => c.change > 0).slice(0, 3).map((c) => `「${c.category}」比上个月多花 ${c.change} 元（${c.before} → ${c.now}）`),
    invalid ? `${invalid} 条记录金额或方向无效，没有计入。` : '',
  ].filter(Boolean);
  return { items: [value], text: lines.join('\n'), count: 1 };
}

// ---------- 结论过期复核 ----------

export interface MapLike { id: string; title: string; kind: string; meta: Record<string, any>; created_at: string }
export interface StaleMap { id: string; title: string; ageDays: number; limitDays: number; reason: string }

export function staleMaps(maps: MapLike[], now = new Date()): Summary<StaleMap> {
  const items = maps.flatMap((m) => {
    const f = mapFreshness(m, now);
    return f?.stale ? [{ id: m.id, title: m.title, ageDays: f.ageDays, limitDays: f.limitDays, reason: f.reason }] : [];
  }).sort((a, b) => (b.ageDays - b.limitDays) - (a.ageDays - a.limitDays)).slice(0, 10);
  const text = items.map((m) => `- [${m.title}](/maps/${m.id})：结论已经 ${m.ageDays} 天（超过 ${m.limitDays} 天），${m.reason}。打开地图点「重新核实」，再用它做决定。`).join('\n');
  return { items, text: text || '没有过期的地图结论。', count: items.length };
}
