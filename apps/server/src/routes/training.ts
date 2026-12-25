import { z } from 'zod';
import { one, rows, type Queryable } from '../db.js';
import { addDays, dateString, HttpError, integerQuery, localDayBounds, parse, today, type Route } from '../http.js';
import { taskValue, type TaskValue } from './tasks.js';
import { brier, calibration } from './beliefs.js';
import { aggregateDays } from './health.js';
import { findPatterns, MIN_DAYS, type DayValues } from '../thinking/patterns.js';
import { BASELINE_DAYS as EXPERIMENT_BASELINE, evaluateExperiment, type Experiment } from '../thinking/experiments.js';
import { randomUUID } from 'node:crypto';
import { BASELINE_DAYS, bodySignals, MIN_BASELINE, proteinGap, RECENT_DAYS, sleepDebt, type SignalDay } from '../health/signals.js';

/** The last `span` complete days of sleep, steps, mood and tasks done, and the relations among them. */
export async function personalPatterns(db: Queryable, span = 120) {
  const to = addDays(today(), -1), from = addDays(to, -(span - 1));
  return { from, to, minDays: MIN_DAYS, pairs: findPatterns(await dayValues(db, from, to)) };
}

/** Sleep, steps, mood and to-dos done per day from `from` to `to`, for patterns and experiments. */
export async function dayValues(db: Queryable, from: string, to: string): Promise<DayValues[]> {
  const [agg, done] = await Promise.all([
    aggregateDays(db, from, to),
    rows<{ at: string }>(db, "SELECT completed_at AS at FROM tasks WHERE status='done' AND completed_at >= $1 AND completed_at < $2", [localDayBounds(from)[0], localDayBounds(to)[1]]),
  ]);
  const doneBy = new Map<string, number>();
  for (const t of done) { const d = new Date(t.at); const day = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); doneBy.set(day, (doneBy.get(day) ?? 0) + 1); }
  // A day without any completed task counts as 0 only inside the period the person was using tasks at all;
  // before the first completion it is unknown, not zero.
  const firstDone = [...doneBy.keys()].sort()[0];
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return agg.map((d) => ({ day: d.date, sleep: num(d.sleepHours) && d.sleepHours! > 0 ? d.sleepHours! : undefined, steps: num(d.steps) && d.steps! > 0 ? d.steps! : undefined, mood: num(d.mood), done: firstDone && d.date >= firstDone ? doneBy.get(d.date) ?? 0 : undefined }));
}

/** Today is left out: its steps and sleep are not complete yet. */
export async function personalSignals(db: Queryable) {
  const to = addDays(today(), -1), from = addDays(to, -(RECENT_DAYS + BASELINE_DAYS - 1));
  const agg = await aggregateDays(db, from, to);
  const days: SignalDay[] = agg.map((d) => ({ day: d.date, restingHr: d.restingHr, hrv: d.hrv, sleep: d.sleepHours, steps: d.steps, weight: d.weightKg }));
  // Sleep and protein are compared with the person's own targets (health profile, or the defaults derived from it).
  const { getProfile } = await import('./health.js');
  const { targets } = await import('../health/model.js');
  const t = targets(await getProfile(db));
  return { from, to, recentDays: RECENT_DAYS, baselineDays: BASELINE_DAYS, minBaseline: MIN_BASELINE, ...bodySignals(days), sleepDebt: sleepDebt(days, t.sleepHours), protein: proteinGap(agg.map((d) => (d.meals ? d.proteinG : null)), t.proteinG) };
}

/**
 * 孙学每日修炼: six things worth doing every day, from the user's own framework. Where SunOS has a record that shows an
 * item happened, it is checked automatically with that record as evidence; otherwise the person checks it by hand with
 * a one-line note. Only the manual part is stored (training_days).
 */
export const trainingItems = [
  { id: 'info', label: '发现一个真正有价值的新信息', hint: '在日报里给一条点「有用」会自动勾上；也可以写下它为什么有价值' },
  { id: 'mechanism', label: '理解一个此前不懂的底层机制', hint: '学完知识地图的一个节点，或做一次第一性原理分析' },
  { id: 'bias', label: '修正一个已有的认知偏差', hint: '在判断簿里推翻或修正一条判断' },
  { id: 'asymmetric', label: '发现一个具有非对称收益的机会', hint: '探图里出现上行有依据、至少是最大损失 3 倍的方案会自动勾上；也可以写下它和最大损失' },
  { id: 'compound', label: '完成一件具有长期复利价值的事情', hint: '完成一个关联地图的待办，或坚持一个习惯' },
  { id: 'review', label: '复盘一次自己的决策与行动', hint: '复查判断簿里的一条判断，或写一次复盘' },
] as const;
export type TrainingId = (typeof trainingItems)[number]['id'];

interface Manual { done: boolean; note: string; at: string }
type Evidence = { text: string; href: string };

/**
 * Options that are asymmetric by the payoff card's rules (apps/web/lib/asymmetry.ts): an upside with a stated basis at
 * least 3 times a known maximum loss (a loss of 0 with a backed upside counts). Ratio rounded to one decimal.
 */
export function asymmetricOptions(options: unknown): { name: string; ratio: number | '∞' }[] {
  if (!Array.isArray(options)) return [];
  const out: { name: string; ratio: number | '∞' }[] = [];
  for (const o of options) {
    const p = o?.payoff;
    if (!p || typeof o?.name !== 'string') continue;
    const basis = typeof p.upsideBasis === 'string' && p.upsideBasis.trim();
    const upside = basis && typeof p.upside === 'number' && Number.isFinite(p.upside) && p.upside > 0 ? p.upside : 0;
    const loss = typeof p.maxLoss === 'number' && Number.isFinite(p.maxLoss) ? Math.abs(p.maxLoss) : null;
    if (!upside || loss === null) continue;
    if (loss === 0) { out.push({ name: o.name, ratio: '∞' }); continue; }
    // Compared before rounding: 2.96 rounds to 3.0 but is not 「at least 3 times」 (code review, 2026-11-14).
    if (upside / loss >= 3) out.push({ name: o.name, ratio: Math.round((upside / loss) * 10) / 10 });
  }
  return out;
}

/** Records that show an item happened on `day`, per item. Items without an automatic source return []. */
export async function trainingEvidence(db: Queryable, day: string): Promise<Record<TrainingId, Evidence[]>> {
  const [from, to] = localDayBounds(day);
  const [nodes, fp, fpChat, beliefsChanged, beliefsReviewed, tasks, reflections, freshMaps, usefulInfo] = await Promise.all([
    rows<{ title: string; map_id: string; map: string }>(db, `SELECT n.title, n.map_id, m.title AS map FROM map_nodes n JOIN maps m ON m.id=n.map_id
      WHERE m.kind='knowledge' AND n.status='done' AND n.updated_at >= $1 AND n.updated_at < $2 ORDER BY n.updated_at DESC LIMIT 3`, [from, to]),
    rows<{ id: string; title: string }>(db, `SELECT id, title FROM maps WHERE meta->'firstPrinciples'->>'status'='done'
      AND (CASE WHEN meta->'firstPrinciples'->>'at' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (meta->'firstPrinciples'->>'at')::timestamptz END) >= $1
      AND (CASE WHEN meta->'firstPrinciples'->>'at' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (meta->'firstPrinciples'->>'at')::timestamptz END) < $2 LIMIT 3`, [from, to]),
    rows<{ conversation_id: string }>(db, `SELECT conversation_id FROM chat_messages WHERE role='assistant' AND meta ? 'firstPrinciples' AND created_at >= $1 AND created_at < $2 LIMIT 3`, [from, to]),
    rows<{ statement: string }>(db, `SELECT statement FROM beliefs b, jsonb_array_elements(b.reviews) r
      WHERE r->>'verdict' IN ('refuted','revised') AND (r->>'at')::timestamptz >= $1 AND (r->>'at')::timestamptz < $2 LIMIT 3`, [from, to]),
    rows<{ statement: string }>(db, `SELECT statement FROM beliefs b, jsonb_array_elements(b.reviews) r
      WHERE (r->>'at')::timestamptz >= $1 AND (r->>'at')::timestamptz < $2 LIMIT 3`, [from, to]),
    rows<{ title: string; kind: string; map: string | null }>(db, `SELECT t.title, t.kind, m.title AS map FROM tasks t LEFT JOIN maps m ON m.id=t.map_id
      WHERE t.status='done' AND t.completed_at >= $1 AND t.completed_at < $2 AND (t.map_id IS NOT NULL OR t.kind='habit') ORDER BY t.completed_at DESC LIMIT 3`, [from, to]),
    rows<{ title: string }>(db, `SELECT title FROM journal_entries WHERE kind='reflection' AND entry_date=$1 LIMIT 2`, [day]),
    // Maps whose generation finished on this day, for asymmetric options (checked in code below).
    // An 探索 map's options, or a life plan's paths, which carry the same 收益结构 fields.
    rows<{ id: string; title: string; options: any }>(db, `SELECT id, title, COALESCE(CASE WHEN jsonb_typeof(meta->'atlas'->'options')='array' THEN meta->'atlas'->'options' END, meta->'life'->'paths') AS options FROM maps
      WHERE (jsonb_typeof(meta->'atlas'->'options')='array' OR jsonb_typeof(meta->'life'->'paths')='array')
      AND (CASE WHEN meta->'generation'->>'finishedAt' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (meta->'generation'->>'finishedAt')::timestamptz END) >= $1
      AND (CASE WHEN meta->'generation'->>'finishedAt' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (meta->'generation'->>'finishedAt')::timestamptz END) < $2 LIMIT 10`, [from, to]),
    // Brief items marked 有用 on this day (PUT /api/brief/:id/items/:index/useful).
    rows<{ headline: string }>(db, `SELECT it->>'headline' AS headline FROM daily_briefs b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.items)='array' THEN b.items ELSE '[]'::jsonb END) it
      WHERE it ? 'useful' AND (CASE WHEN it->'useful'->>'at' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (it->'useful'->>'at')::timestamptz END) >= $1
      AND (CASE WHEN it->'useful'->>'at' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (it->'useful'->>'at')::timestamptz END) < $2 LIMIT 3`, [from, to]),
  ]);
  return {
    info: usefulInfo.map((u) => ({ text: `日报里标为有用：${String(u.headline ?? '').slice(0, 40)}`, href: '/maps/brief' })),
    asymmetric: freshMaps.flatMap((m) => asymmetricOptions(m.options).map((o) => ({ text: `「${m.title}」里的「${o.name}」：有依据的上行约是最大损失的 ${o.ratio} 倍`, href: `/maps/${m.id}` }))).slice(0, 3),
    mechanism: [
      ...nodes.map((n) => ({ text: `学完「${n.title}」（${n.map}）`, href: `/maps/${n.map_id}` })),
      ...fp.map((m) => ({ text: `第一性原理分析「${m.title}」`, href: `/maps/${m.id}` })),
      ...fpChat.map((c) => ({ text: '在对话里做了一次第一性原理分析', href: `/chat?id=${c.conversation_id}` })),
    ].slice(0, 3),
    bias: beliefsChanged.map((b) => ({ text: `改了主意：${b.statement.slice(0, 40)}`, href: '/beliefs?view=changed' })),
    compound: tasks.map((t) => ({ text: `完成「${t.title}」${t.map ? `（${t.map}）` : t.kind === 'habit' ? '（习惯）' : ''}`, href: '/tasks?view=done' })),
    review: [
      ...beliefsReviewed.map((b) => ({ text: `复查判断：${b.statement.slice(0, 40)}`, href: '/beliefs' })),
      ...reflections.map((r) => ({ text: `写了复盘「${r.title}」`, href: '/journal' })),
    ].slice(0, 3),
  };
}

async function manualFor(db: Queryable, day: string): Promise<Partial<Record<TrainingId, Manual>>> {
  return (await one<{ manual: Partial<Record<TrainingId, Manual>> }>(db, 'SELECT manual FROM training_days WHERE day=$1', [day]))?.manual ?? {};
}

/** One day: each item done by evidence or by hand. */
export async function trainingDay(db: Queryable, day: string) {
  const [evidence, manual] = await Promise.all([trainingEvidence(db, day), manualFor(db, day)]);
  const items = trainingItems.map((it) => {
    const m = manual[it.id];
    const auto = evidence[it.id];
    return { id: it.id, label: it.label, hint: it.hint, done: auto.length > 0 || Boolean(m?.done), auto: auto.length > 0, evidence: auto, note: m?.done ? m.note : '' };
  });
  return { day, items, done: items.filter((i) => i.done).length };
}

export const trainingRoutes: Route = (app, { db }) => {
  /**
   * Where the last `days` of finished to-dos went: compounding, maintenance, consumption, unclassified. A warning when
   * consumption outweighs compounding (「不在低价值问题上消耗生命」).
   */
  app.get('/api/tasks/value', async (req) => {
    // Fewer than 1 day is not a window: rejected rather than silently turned into 1 (probe 2026-11-14). More than 90 is
    // capped at 90, as specified.
    const rawDays = (req.query as Record<string, unknown>)?.days;
    if (rawDays !== undefined && /^-?\d+$/.test(String(rawDays)) && Number(rawDays) < 1) throw new HttpError(400, 'DAYS_RANGE', '天数至少是 1');
    const days = integerQuery(rawDays, 7, 1, 90);
    const done = await rows<{ title: string; map_id: string | null; kind: string; meta: Record<string, any> }>(db, "SELECT title, map_id, kind, meta FROM tasks WHERE status='done' AND completed_at > now() - ($1 || ' days')::interval", [String(days)]);
    const counts: Record<TaskValue | 'unclassified', number> = { compound: 0, maintain: 0, consume: 0, unclassified: 0 };
    for (const t of done) counts[taskValue(t as any).value ?? 'unclassified']++;
    const warning = counts.consume > counts.compound ? `最近 ${days} 天完成的事里，消耗类（${counts.consume}）比复利类（${counts.compound}）多：想想哪些可以不做、少做或交给别人。` : null;
    return { days, total: done.length, counts, warning };
  });

  /** 我在积累什么: what the person's time has built up, from records only. */
  app.get('/api/growth', async () => {
    const [nodes, maps, lessons, beliefs, streak, analyses] = await Promise.all([
      one<{ n: number }>(db, "SELECT count(*)::int AS n FROM map_nodes n JOIN maps m ON m.id=n.map_id WHERE m.kind='knowledge' AND n.status='done' AND n.parent_id IS NOT NULL"),
      one<{ n: number }>(db, "SELECT count(*)::int AS n FROM maps WHERE NOT archived"),
      one<{ n: number }>(db, "SELECT count(*)::int AS n FROM journal_entries WHERE kind='reflection' AND data ? 'lesson'"),
      rows<{ confidence: '高' | '中' | '低'; status: 'active' | 'confirmed' | 'refuted' | 'revised'; probability: number | null; source: string }>(db, 'SELECT confidence, status, probability, source FROM beliefs'),
      one<{ n: number; title: string | null }>(db, "SELECT coalesce(max((meta->>'streak')::int),0) AS n, (array_agg(title ORDER BY (meta->>'streak')::int DESC NULLS LAST))[1] AS title FROM tasks WHERE kind='habit'"),
      one<{ n: number }>(db, "SELECT (SELECT count(*) FROM maps WHERE meta->'firstPrinciples'->>'status'='done') + (SELECT count(*) FROM chat_messages WHERE role='assistant' AND meta ? 'firstPrinciples') AS n"),
    ]);
    const settled = calibration(beliefs).reduce((a, c) => ({ n: a.n + c.settled, right: a.right + c.right }), { n: 0, right: 0 });
    const b = brier(beliefs);
    return {
      mastered: nodes?.n ?? 0, maps: maps?.n ?? 0, rules: lessons?.n ?? 0, analyses: Number(analyses?.n ?? 0),
      judgments: { total: beliefs.length, settled: settled.n, hitRate: settled.n ? settled.right / settled.n : null, brier: b.score },
      bestStreak: streak?.n ? { days: streak.n, habit: streak.title } : null,
    };
  });

  /** Today (or `day`) plus the six days before: per-day totals and the item missed most often. */
  app.get('/api/training', async (req) => {
    const { day = today() } = parse(z.object({ day: dateString.optional() }), req.query);
    const days = await Promise.all(Array.from({ length: 7 }, (_, i) => trainingDay(db, addDays(day, i - 6))));
    const missed = trainingItems.map((it) => ({ id: it.id, label: it.label, missed: days.filter((d) => !d.items.find((x) => x.id === it.id)!.done).length })).sort((a, b) => b.missed - a.missed);
    let streak = 0;
    for (const d of [...days].reverse()) { if (d.done > 0) streak++; else break; }
    return { today: days.at(-1), week: days.map((d) => ({ day: d.day, done: d.done })), mostMissed: missed[0].missed >= 4 ? missed[0] : null, streak };
  });

  /**
   * 你的规律: relations between sleep, steps, mood and tasks done over the last `days` days (thinking/patterns.ts).
   * Today is left out because its records are not complete yet.
   */
  app.get('/api/patterns', async (req) => {
    const span = integerQuery((req.query as { days?: unknown }).days, 120, 14, 365);
    return personalPatterns(db, span);
  });

  /**
   * 自己做对照实验 (thinking/experiments.ts): started from a relation in 你的规律, kept in settings, evaluated by code on
   * every read. At most one running experiment per relation, and at most 10 kept.
   */
  const EXPERIMENTS = 'health_experiments';
  const loadExperiments = async (): Promise<Experiment[]> => {
    const row = await one<{ value: { items?: Experiment[] } }>(db, 'SELECT value FROM settings WHERE key=$1', [EXPERIMENTS]);
    return Array.isArray(row?.value?.items) ? row!.value.items! : [];
  };
  const saveExperiments = (items: Experiment[]) => db.query('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [EXPERIMENTS, JSON.stringify({ items })]);

  app.get('/api/health/experiments', async () => {
    const items = await loadExperiments();
    if (!items.length) return { items: [] };
    const now = today();
    const earliest = items.map((e) => addDays(e.start, -EXPERIMENT_BASELINE)).sort()[0];
    const latest = items.map((e) => addDays(e.start, e.days + 1)).sort().reverse()[0];
    // Up to yesterday: today's records are not complete, and with lag 1 the last outcome day is read the morning after
    // the experiment ends (review, 2026-11-17).
    const yesterday = addDays(now, -1);
    const values = await dayValues(db, earliest, latest < yesterday ? latest : yesterday);
    return { items: items.map((e) => ({ ...e, result: evaluateExperiment(e, values, now) })) };
  });

  app.post('/api/health/experiments', async (req) => {
    const metric = z.enum(['sleep', 'steps', 'mood', 'done']);
    const v = parse(z.object({ x: metric, y: metric, lag: z.union([z.literal(0), z.literal(1)]).default(0), target: z.number().positive().max(100000), days: z.number().int().min(5).max(21).default(7) }).refine((x) => x.x !== x.y, '要改变的和要观察的不能是同一项').refine((x) => x.x !== 'sleep' || (x.target >= 4 && x.target <= 11), '睡眠目标要在 4 到 11 小时之间').refine((x) => x.x !== 'steps' || x.target <= 30000, '步数目标不能超过 30000').refine((x) => x.x !== 'mood' || x.target <= 5, '心情目标在 1 到 5 分之间').refine((x) => x.x !== 'done' || x.target <= 30, '每天完成的待办目标不能超过 30 件'), req.body);
    const items = await loadExperiments();
    const now = today();
    if (items.some((e) => e.x === v.x && e.y === v.y && addDays(e.start, e.days - 1) >= now)) throw new HttpError(409, 'EXPERIMENT_RUNNING', '这一组已经在做对照了，等它结束再开始新的');
    const e: Experiment = { id: randomUUID(), x: v.x, y: v.y, lag: v.lag, target: v.target, start: now, days: v.days, createdAt: new Date().toISOString() };
    // At most 10 kept: finished ones go first, so a running experiment is never dropped silently (review, 2026-11-17).
    const running = items.filter((x) => addDays(x.start, x.days - 1) >= now), done = items.filter((x) => addDays(x.start, x.days - 1) < now);
    if (running.length >= 10) throw new HttpError(409, 'TOO_MANY_EXPERIMENTS', '同时在做的对照已经有 10 个了，先停掉一个');
    await saveExperiments([e, ...running, ...done].slice(0, 10));
    return e;
  });

  app.delete('/api/health/experiments/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string().uuid() }), req.params);
    const items = await loadExperiments();
    if (!items.some((e) => e.id === id)) throw new HttpError(404, 'NOT_FOUND', '找不到这个实验');
    await saveExperiments(items.filter((e) => e.id !== id));
    return { ok: true };
  });

  /** 身体信号: recent days against the person's own baseline, and the weight trend (health/signals.ts). */
  app.get('/api/health/signals', async () => personalSignals(db));

  /** Check or uncheck an item by hand for a day (not in the future), with a one-line note when checking. */
  app.put('/api/training/:day/:item', async (req) => {
    const { day, item } = parse(z.object({ day: dateString, item: z.enum(trainingItems.map((i) => i.id) as [TrainingId, ...TrainingId[]]) }), req.params);
    const body = parse(z.object({ done: z.boolean(), note: z.string().trim().max(300).default('') }), req.body ?? {});
    if (day > today()) throw new HttpError(400, 'TRAINING_FUTURE', '不能勾选还没到的日子');
    if (body.done && !body.note) throw new HttpError(400, 'TRAINING_NOTE', '写一句具体做了什么，再勾选');
    const value: Manual = { done: body.done, note: body.note, at: new Date().toISOString() };
    await db.query(`INSERT INTO training_days(day, manual) VALUES ($1, jsonb_build_object($2::text, $3::jsonb))
      ON CONFLICT (day) DO UPDATE SET manual = training_days.manual || jsonb_build_object($2::text, $3::jsonb), updated_at=now()`, [day, item, JSON.stringify(value)]);
    return trainingDay(db, day);
  });
};
