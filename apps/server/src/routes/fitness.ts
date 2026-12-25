import { z } from 'zod';
import { one, rows, tx, type Queryable } from '../db.js';
import { addDays, dateString, HttpError, integerQuery, modelRef, notFound, parse, today, uuid, type Route } from '../http.js';
import { catalogue, categoryLabel, exerciseById, goalKinds, goalReview, majorMuscles, muscleLabel, placeLabel, sessionLoad, trainingSummary, trainingText, type GoalKind, type Muscle, type Place, type SessionRecord, type WorkoutInput } from '../health/training.js';
import { bodyWeight, catalogueView, loadSessions, normalizeExercises, workoutEntry, workoutSchema } from '../health/workouts.js';
import { aggregateDays, getProfile } from './health.js';
import { targets } from '../health/model.js';
import { signalsText } from '../health/signals.js';
import { createFitnessSessionTask } from './tasks.js';

interface GoalRow { id: string; kind: GoalKind; title: string; note: string; places: Place[]; days_per_week: number; minutes_per_session: number; start_date: string; deadline: string | null; status: string; plan: any; analysis: any; created_at: string; updated_at: string }
const toGoal = (g: GoalRow) => ({ id: g.id, kind: g.kind, kindLabel: goalKinds[g.kind]?.label ?? g.kind, title: g.title, note: g.note, places: g.places ?? [], daysPerWeek: g.days_per_week, minutesPerSession: g.minutes_per_session, startDate: g.start_date, deadline: g.deadline, status: g.status, plan: g.plan, analysis: g.analysis, createdAt: g.created_at, updatedAt: g.updated_at });
const kindEnum = z.enum(['lean_muscle', 'fat_loss', 'strength', 'endurance', 'general']);
const placeEnum = z.enum(['gym', 'home', 'outdoor']);
const goalInput = z.object({
  kind: kindEnum, title: z.string().trim().min(1).max(100).optional(), note: z.string().max(2000).default(''),
  places: z.array(placeEnum).max(3).default(['gym']), daysPerWeek: z.number().int().min(1).max(7).default(3), minutesPerSession: z.number().int().min(10).max(240).default(45),
  deadline: dateString.nullable().optional(),
});
const weekdayLabel = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** Training sessions and their summary for the last `days` days, today included. */
export async function trainingState(db: Queryable, days = 56) {
  const to = today();
  const { sessions, body } = await loadSessions(db, addDays(to, -(Math.max(days, 56) - 1)), to);
  return { to, sessions, body, summary: trainingSummary(sessions, to) };
}

/** Everything the goal checks read: training, protein, sleep, energy, weight and body signals. */
export async function goalInputs(db: Queryable) {
  const { personalSignals } = await import('./training.js');
  const [state, signals, profile] = await Promise.all([trainingState(db), personalSignals(db), getProfile(db)]);
  const t = targets(profile);
  const week = await aggregateDays(db, addDays(today(), -7), addDays(today(), -1));
  const kcalDays = week.filter((d) => d.meals && d.kcalIn !== null && !d.missingMealFields?.kcal);
  const kcalAverage = kcalDays.length ? Math.round(kcalDays.reduce((s, d) => s + d.kcalIn!, 0) / kcalDays.length) : null;
  return { state, signals, profile, t, kcal: { average: kcalAverage, days: kcalDays.length, tdee: t.tdee } };
}

export function reviewFor(kind: GoalKind, inputs: Awaited<ReturnType<typeof goalInputs>>) {
  const { state, signals, kcal } = inputs;
  return goalReview({
    kind, weightKg: state.body.source === 'reference' ? null : state.body.kg, summary: state.summary,
    protein: { average: signals.protein.average, days: signals.protein.days },
    sleep: { average: signals.sleepDebt.average, nights: signals.sleepDebt.nights, debtHours: signals.sleepDebt.debtHours, target: signals.sleepDebt.target },
    kcal, weight: { state: signals.weight.state, perWeek: signals.weight.perWeek }, strain: signals.combined === 'strain',
  });
}

/** Code-computed plan figures: protein and energy targets, and what the planned week covers. */
function planFigures(kind: GoalKind, weightKg: number | null, tdee: number | null, sessions: PlanSession[], bodyKg: number) {
  const g = goalKinds[kind];
  const protein = weightKg ? Math.round(weightKg * g.proteinPerKg) : null;
  const shift = { lean_muscle: -150, fat_loss: -500, strength: 200, endurance: 0, general: 0 }[kind];
  const kcal = tdee ? tdee + shift : null;
  const sets: Partial<Record<Muscle, number>> = {};
  let minutes = 0, kcalBurn = 0, activeMin = 0, strength = 0;
  for (const s of sessions) {
    const l = sessionLoad({ minutes: s.minutes, rpe: s.rpe, exercises: s.exercises.map((x) => ({ exerciseId: x.exerciseId, sets: Array.from({ length: x.sets }, () => ({ reps: x.reps || undefined, seconds: x.seconds || undefined })), minutes: x.minutes, distanceKm: x.distanceKm })) } as WorkoutInput, bodyKg);
    s.estimate = { kcal: l.kcal, load: l.load, sets: l.sets };
    for (const [m, v] of Object.entries(l.muscleSets)) sets[m as Muscle] = Math.round(((sets[m as Muscle] ?? 0) + v!) * 10) / 10;
    minutes += l.minutes; kcalBurn += l.kcal; activeMin += l.moderateMin + 2 * l.vigorousMin; if (l.strength) strength++;
  }
  const short = g.setsPerMuscle ? majorMuscles.filter((m) => (sets[m] ?? 0) < g.setsPerMuscle!) : [];
  return { proteinG: protein, proteinPerKg: g.proteinPerKg, kcal, kcalShift: shift, week: { minutes: Math.round(minutes), kcal: kcalBurn, activeMin, strengthSessions: strength, muscleSets: sets, shortMuscles: short } };
}

interface PlanExercise { exerciseId: string; label: string; sets: number; reps: number | null; seconds: number | null; minutes: number | null; distanceKm: number | null; restSec: number | null; note: string }
interface PlanSession { weekday: number; title: string; focus: string; place: Place; minutes: number; rpe: number; exercises: PlanExercise[]; why: string; estimate?: { kcal: number; load: number | null; sets: number } }

const ids = catalogue.map((e) => e.id);
const planSchema = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '两三句话说明这套计划的思路，以及为什么适合这个人' },
    sessions: { type: 'array', description: '一周的训练日，数量等于每周训练天数', items: { type: 'object', properties: {
      weekday: { type: 'integer', description: '0=周日 1=周一 … 6=周六' }, title: { type: 'string', description: '简短名称，如「上肢推」「下肢 + 核心」「轻松跑」' }, focus: { type: 'string' },
      place: { type: 'string', enum: ['gym', 'home', 'outdoor'] }, minutes: { type: 'integer' }, rpe: { type: 'integer', description: '目标主观用力 1-10' },
      exercises: { type: 'array', items: { type: 'object', properties: {
        exerciseId: { type: 'string', enum: ids }, sets: { type: 'integer' }, reps: { type: 'integer', description: '每组次数；计时或有氧动作填 0' },
        seconds: { type: 'integer', description: '每组秒数，平板支撑等计时动作；其他填 0' }, minutes: { type: 'integer', description: '有氧动作的分钟数；力量动作填 0' },
        distanceKm: { type: 'number', description: '跑步/快走/骑行的距离；不适用填 0' }, restSec: { type: 'integer' }, note: { type: 'string', description: '动作要点或加重规则，一句' },
      }, required: ['exerciseId', 'sets', 'reps', 'seconds', 'minutes', 'distanceKm', 'restSec', 'note'] } },
      why: { type: 'string', description: '这一天为什么这样安排，一句' },
    }, required: ['weekday', 'title', 'focus', 'place', 'minutes', 'rpe', 'exercises', 'why'] } },
    progression: { type: 'string', description: '接下来 4 周怎么加量（Markdown，3-5 条）' },
    nutrition: { type: 'array', items: { type: 'string' }, description: '饮食上的 3-4 条具体做法，围绕给定的蛋白质和热量目标' },
    recovery: { type: 'array', items: { type: 'string' }, description: '睡眠和恢复的 2-3 条做法' },
    cautions: { type: 'array', items: { type: 'string' }, description: '需要注意的地方（伤病、身体信号、数据缺失）' },
  },
  required: ['summary', 'sessions', 'progression', 'nutrition', 'recovery', 'cautions'],
};
const analysisSchema = {
  type: 'object',
  properties: {
    headline: { type: 'string', description: '一句话结论' },
    summary: { type: 'string', description: 'Markdown 150-300 字：训练、饮食、睡眠和身体信号放在一起看，进展如何、卡在哪里' },
    wins: { type: 'array', items: { type: 'string' } },
    risks: { type: 'array', items: { type: 'string' } },
    actions: { type: 'array', description: '3-5 条按优先级排序、本周就能做的事', items: { type: 'object', properties: {
      area: { type: 'string', enum: ['训练', '营养', '睡眠', '恢复', '体重'] }, title: { type: 'string', description: '可以直接当待办标题，20 字内' }, detail: { type: 'string' }, dueInDays: { type: 'integer', description: '几天内做，0-7' },
    }, required: ['area', 'title', 'detail', 'dueInDays'] } },
  },
  required: ['headline', 'summary', 'wins', 'risks', 'actions'],
};

function profileLine(profile: any, body: { kg: number; source: string }) {
  const age = Number.isInteger(profile.birthYear) ? new Date().getFullYear() - profile.birthYear : null;
  return `${profile.sex === 'male' ? '男' : profile.sex === 'female' ? '女' : '性别未知'}，年龄 ${age ?? '未知'}，身高 ${typeof profile.heightCm === 'number' ? profile.heightCm : '未知'}cm，体重 ${body.source === 'reference' ? '未知（按 65kg 参考值计算）' : `${body.kg}kg`}；健康状况：${typeof profile.conditions === 'string' && profile.conditions ? profile.conditions : '未填'}`;
}
const checksText = (review: ReturnType<typeof goalReview>) => review.checks.map((c) => `- [${c.area}] ${c.label}：${c.value}；目标 ${c.target}；${({ met: '达到', partial: '部分达到', missed: '没达到', unknown: '数据不足', warning: '需要注意' } as const)[c.state]}`).join('\n');

export const fitnessRoutes: Route = (app, { db, ai }) => {
  app.get('/api/health/exercises', async () => ({
    exercises: catalogueView(), muscles: muscleLabel, places: placeLabel, categories: categoryLabel,
    goalKinds: Object.entries(goalKinds).map(([id, g]) => ({ id, label: g.label, tagline: g.tagline })),
  }));

  /** Load of a workout before it is saved, for the form. */
  app.post('/api/health/workouts/preview', async (req) => {
    const input = parse(workoutSchema, req.body);
    const body = await bodyWeight(db);
    return { load: sessionLoad({ place: input.place, minutes: input.minutes, rpe: input.rpe, exercises: normalizeExercises(input.exercises) } as WorkoutInput, body.kg), bodyWeight: body };
  });

  app.post('/api/health/workouts', async (req) => {
    const input = parse(workoutSchema, req.body);
    if (input.date && input.date > today()) throw new HttpError(400, 'WORKOUT_FUTURE', '不能记录还没到的日子');
    const entry = await workoutEntry(db, input);
    const row = await one<{ id: string }>(db, "INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'workout',$2,$3,$4) RETURNING id", [input.date ?? today(), entry.title, entry.body, JSON.stringify(entry.data)]);
    return { id: row!.id, date: input.date ?? today(), title: entry.title, load: entry.load, bodyWeight: entry.bodyWeight };
  });

  app.put('/api/health/workouts/:id', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const input = parse(workoutSchema, req.body);
    if (input.date && input.date > today()) throw new HttpError(400, 'WORKOUT_FUTURE', '不能记录还没到的日子');
    const entry = await workoutEntry(db, input);
    const current = await one<{ data: any }>(db, "SELECT data FROM journal_entries WHERE id=$1 AND kind='workout'", [id]);
    if (!current) throw notFound('运动记录');
    // Keep where the record came from (a plan, a watch import).
    const data = { ...entry.data, source: current.data?.source ?? 'manual', ...(current.data?.importSource ? { importSource: current.data.importSource } : {}) };
    await db.query('UPDATE journal_entries SET entry_date=COALESCE($2, entry_date), title=$3, body=$4, data=$5, updated_at=now() WHERE id=$1', [id, input.date ?? null, entry.title, entry.body, JSON.stringify(data)]);
    return { id, title: entry.title, load: entry.load };
  });

  /** Sessions of the last `days` days (newest first) and the training summary. */
  app.get('/api/health/training', async (req) => {
    const days = integerQuery((req.query as { days?: unknown }).days, 28, 7, 180);
    const state = await trainingState(db, days);
    const from = addDays(state.to, -(days - 1));
    const raw = await rows<{ id: string; body: string; data: any }>(db, "SELECT id, body, data FROM journal_entries WHERE kind='workout' AND entry_date BETWEEN $1 AND $2", [from, state.to]);
    const byId = new Map(raw.map((r) => [r.id, r]));
    return {
      bodyWeight: state.body, summary: state.summary,
      sessions: state.sessions.filter((s) => s.date >= from).map((s) => ({ ...s, note: byId.get(s.id)?.body ?? '', editable: Array.isArray(byId.get(s.id)?.data?.exercises), input: Array.isArray(byId.get(s.id)?.data?.exercises) ? { place: byId.get(s.id)!.data.place ?? null, minutes: byId.get(s.id)!.data.minutes ?? null, rpe: byId.get(s.id)!.data.rpe ?? null, exercises: byId.get(s.id)!.data.exercises } : null })),
    };
  });

  app.get('/api/health/fitness-goals', async () => {
    const list = await rows<GoalRow>(db, "SELECT *, start_date::text AS start_date, deadline::text AS deadline FROM fitness_goals WHERE status <> 'archived' ORDER BY status='done', created_at DESC");
    if (!list.length) return { items: [] };
    const inputs = await goalInputs(db);
    return { items: list.map((g) => ({ ...toGoal(g), review: reviewFor(g.kind, inputs) })) };
  });

  app.post('/api/health/fitness-goals', async (req) => {
    const v = parse(goalInput, req.body);
    const count = await one<{ n: number }>(db, "SELECT count(*)::int AS n FROM fitness_goals WHERE status='active'");
    if ((count?.n ?? 0) >= 5) throw new HttpError(409, 'TOO_MANY_GOALS', '同时进行的健身目标最多 5 个，先完成或归档一个');
    const row = await one<GoalRow>(db, `INSERT INTO fitness_goals(kind,title,note,places,days_per_week,minutes_per_session,deadline) VALUES ($1,$2,$3,$4,$5,$6,$7)
      RETURNING *, start_date::text AS start_date, deadline::text AS deadline`, [v.kind, v.title ?? goalKinds[v.kind].label, v.note, JSON.stringify(v.places.length ? v.places : ['gym']), v.daysPerWeek, v.minutesPerSession, v.deadline ?? null]);
    return toGoal(row!);
  });

  app.patch('/api/health/fitness-goals/:id', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const v = parse(goalInput.partial().extend({ status: z.enum(['active', 'done', 'archived']).optional() }).strict(), req.body);
    const sets: string[] = [], values: unknown[] = [id];
    const col: Record<string, string> = { kind: 'kind', title: 'title', note: 'note', places: 'places', daysPerWeek: 'days_per_week', minutesPerSession: 'minutes_per_session', deadline: 'deadline', status: 'status' };
    for (const [k, c] of Object.entries(col)) if ((v as any)[k] !== undefined) { values.push(k === 'places' ? JSON.stringify((v as any)[k]) : (v as any)[k]); sets.push(`${c}=$${values.length}`); }
    if (!sets.length) throw new HttpError(400, 'NOTHING_TO_UPDATE', '没有要修改的内容');
    const row = await one<GoalRow>(db, `UPDATE fitness_goals SET ${sets.join(', ')}, updated_at=now() WHERE id=$1 RETURNING *, start_date::text AS start_date, deadline::text AS deadline`, values);
    if (!row) throw notFound('健身目标');
    return toGoal(row);
  });

  app.delete('/api/health/fitness-goals/:id', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const res = await db.query('DELETE FROM fitness_goals WHERE id=$1', [id]);
    if (!res.rowCount) throw notFound('健身目标');
    return { ok: true };
  });

  const loadGoal = async (id: string) => {
    const g = await one<GoalRow>(db, 'SELECT *, start_date::text AS start_date, deadline::text AS deadline FROM fitness_goals WHERE id=$1', [id]);
    if (!g) throw notFound('健身目标');
    return g;
  };

  /** AI weekly plan. Exercise ids are limited to the catalogue; targets and the week's coverage are computed by code. */
  app.post('/api/health/fitness-goals/:id/plan', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const { model } = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    const g = await loadGoal(id);
    const inputs = await goalInputs(db);
    const review = reviewFor(g.kind, inputs);
    const weightKg = inputs.state.body.source === 'reference' ? null : inputs.state.body.kg;
    const kindInfo = goalKinds[g.kind];
    const places = (g.places?.length ? g.places : ['gym']) as Place[];
    const fit = catalogue.filter((e) => e.places.some((p) => places.includes(p)));
    const preview = planFigures(g.kind, weightKg, inputs.t.tdee, [], inputs.state.body.kg);
    const result = await ai.generate({
      feature: 'health', model, schema: planSchema, maxTokens: 8000,
      system: `你是一位严谨的力量与体能教练。只用给定动作库里的动作（exerciseId 必须来自列表，且适合用户能去的场地），按用户每周能练的天数和每次时长排课。新手从中等容量开始，动作标准优先。不做医疗诊断；有伤病或身体信号异常时降低强度并写进 cautions。蛋白质和热量目标已经由代码算好，饮食建议围绕这两个数字写，不要另算。每周总组数、各肌群组数、消耗和时长由系统根据你排的课另外计算并展示，summary 和 why 里不要写这些合计数字。今天是 ${today()}。`,
      prompt: `目标：${g.title}（类型「${kindInfo.label}」：${kindInfo.tagline}）${g.note ? `；用户补充：${g.note}` : ''}${g.deadline ? `；截止 ${g.deadline}` : ''}
每周练 ${g.days_per_week} 天，每次约 ${g.minutes_per_session} 分钟；能去的场地：${places.map((p) => placeLabel[p]).join('、')}
用户：${profileLine(inputs.profile, inputs.state.body)}
代码算好的目标：蛋白质 ${preview.proteinG ?? '未知（缺体重）'} 克/天（${kindInfo.proteinPerKg} 克/公斤）；热量 ${preview.kcal ?? '未知'} kcal/天（估算消耗 ${inputs.t.tdee ?? '未知'}，调整 ${preview.kcalShift}）${kindInfo.setsPerMuscle ? `；每个主要肌群每周至少 ${kindInfo.setsPerMuscle} 组` : ''}；每周中高强度活动至少 ${kindInfo.activeMinWeek} 分钟
${trainingText(inputs.state.summary, inputs.state.sessions)}
${signalsText(inputs.signals)}
目标对照（代码计算）：
${checksText(review)}
动作库（id：名称，类别，场地，主练肌群）：
${fit.map((e) => `${e.id}：${e.label}，${categoryLabel[e.category]}，${e.places.map((p) => placeLabel[p]).join('/')}${e.primary.length ? `，${e.primary.map((m) => muscleLabel[m]).join('/')}` : ''}`).join('\n')}`,
    });
    const raw = result.json as any;
    const sessions: PlanSession[] = (Array.isArray(raw?.sessions) ? raw.sessions : []).slice(0, 7).map((s: any) => ({
      weekday: Number.isInteger(s.weekday) && s.weekday >= 0 && s.weekday <= 6 ? s.weekday : 1, title: String(s.title ?? '训练').slice(0, 40), focus: String(s.focus ?? '').slice(0, 120),
      place: places.includes(s.place) ? s.place : places[0], minutes: Math.min(240, Math.max(10, Math.round(Number(s.minutes) || g.minutes_per_session))), rpe: Math.min(10, Math.max(1, Math.round(Number(s.rpe) || 6))),
      // Ids outside the catalogue are dropped rather than guessed.
      exercises: (Array.isArray(s.exercises) ? s.exercises : []).filter((x: any) => exerciseById(x?.exerciseId)).slice(0, 12).map((x: any) => ({
        exerciseId: x.exerciseId, label: exerciseById(x.exerciseId)!.label, sets: Math.min(10, Math.max(1, Math.round(Number(x.sets) || 3))), reps: Number(x.reps) > 0 ? Math.round(x.reps) : null,
        seconds: Number(x.seconds) > 0 ? Math.round(x.seconds) : null, minutes: Number(x.minutes) > 0 ? Math.round(x.minutes) : null, distanceKm: Number(x.distanceKm) > 0 ? Math.round(x.distanceKm * 10) / 10 : null,
        restSec: Number(x.restSec) > 0 ? Math.round(x.restSec) : null, note: String(x.note ?? '').slice(0, 200),
      })),
      why: String(s.why ?? '').slice(0, 200),
    })).filter((s: PlanSession) => s.exercises.length);
    if (!sessions.length) throw new HttpError(502, 'PLAN_EMPTY', '模型没有给出可用的训练日，请重试或换一个模型');
    sessions.sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7));
    const figures = planFigures(g.kind, weightKg, inputs.t.tdee, sessions, inputs.state.body.kg);
    const plan = { at: new Date().toISOString(), model: result.model, summary: String(raw.summary ?? ''), sessions, progression: String(raw.progression ?? ''), nutrition: (raw.nutrition ?? []).map(String), recovery: (raw.recovery ?? []).map(String), cautions: (raw.cautions ?? []).map(String), figures };
    const row = await one<GoalRow>(db, 'UPDATE fitness_goals SET plan=$2, updated_at=now() WHERE id=$1 RETURNING *, start_date::text AS start_date, deadline::text AS deadline', [id, JSON.stringify(plan)]);
    return toGoal(row!);
  });

  /** AI progress analysis over the code checks: training, meals, sleep and body signals together. */
  app.post('/api/health/fitness-goals/:id/analysis', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const { model } = parse(z.object({ model: modelRef.nullable().optional() }), req.body ?? {});
    const g = await loadGoal(id);
    const inputs = await goalInputs(db);
    const review = reviewFor(g.kind, inputs);
    const { healthSummaryText } = await import('./health.js');
    const kindInfo = goalKinds[g.kind];
    const result = await ai.generate({
      feature: 'health', model, schema: analysisSchema, maxTokens: 6000,
      system: `你是一位严谨、温和的健身与营养教练。把训练、饮食、睡眠和身体信号放在一起分析这个人离目标还有多远。所有数字只能引用下面由代码算出的结果，不要自己估算或编造；数据不足就直说并建议补哪项记录。不做医疗诊断，出现明显异常时建议就医。今天是 ${today()}。`,
      prompt: `目标：${g.title}（${kindInfo.label}：${kindInfo.tagline}），开始于 ${g.start_date}${g.deadline ? `，截止 ${g.deadline}` : ''}${g.note ? `；用户补充：${g.note}` : ''}
用户：${profileLine(inputs.profile, inputs.state.body)}
目标对照（代码计算，总分 ${review.score ?? '—'}，${review.known} 项可判断里 ${review.met} 项达到）：
${checksText(review)}
${trainingText(inputs.state.summary, inputs.state.sessions)}
${signalsText(inputs.signals)}
最近 14 天每日记录：
${await healthSummaryText(db as any, 14)}
${g.plan ? `当前训练计划：${g.plan.sessions.map((s: PlanSession) => `${weekdayLabel[s.weekday]} ${s.title}`).join('、')}` : '还没有训练计划'}`,
    });
    const raw = result.json as any;
    const analysis = { at: new Date().toISOString(), model: result.model, score: review.score, headline: String(raw.headline ?? ''), summary: String(raw.summary ?? ''), wins: (raw.wins ?? []).map(String), risks: (raw.risks ?? []).map(String),
      actions: (Array.isArray(raw.actions) ? raw.actions : []).slice(0, 6).map((a: any) => ({ area: String(a.area ?? '训练'), title: String(a.title ?? '').slice(0, 60), detail: String(a.detail ?? '').slice(0, 400), dueInDays: Number.isInteger(a.dueInDays) ? Math.min(7, Math.max(0, a.dueInDays)) : 0 })).filter((a: any) => a.title),
      checks: review.checks };
    const row = await one<GoalRow>(db, 'UPDATE fitness_goals SET analysis=$2, updated_at=now() WHERE id=$1 RETURNING *, start_date::text AS start_date, deadline::text AS deadline', [id, JSON.stringify(analysis)]);
    return { ...toGoal(row!), review };
  });

  /**
   * Planned sessions as to-dos: once for this week (`week`), or as weekly repeating items (`repeat`). Completing one logs
   * the planned workout (routes/tasks.ts). A session that already has an open to-do is skipped.
   */
  app.post('/api/health/fitness-goals/:id/tasks', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    const v = parse(z.object({ sessions: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(), mode: z.enum(['week', 'repeat']).default('week') }), req.body ?? {});
    const g = await loadGoal(id);
    const sessions: PlanSession[] = g.plan?.sessions ?? [];
    if (!sessions.length) throw new HttpError(409, 'NO_PLAN', '先生成训练计划');
    const pick = (v.sessions ?? sessions.map((_, i) => i)).filter((i) => sessions[i]);
    const now = today();
    const todayDow = new Date(`${now}T00:00:00Z`).getUTCDay();
    return tx(db, async (c) => {
      const created: string[] = [], skipped: string[] = [];
      for (const i of pick) {
        const s = sessions[i];
        const key = `${g.id}:${i}:${g.plan.at}`;
        if (await one(c, "SELECT 1 FROM tasks WHERE status='todo' AND meta->'fitnessSession'->>'key'=$1", [key])) { skipped.push(s.title); continue; }
        const due = addDays(now, (s.weekday - todayDow + 7) % 7);
        const notes = `${weekdayLabel[s.weekday]} · ${placeLabel[s.place]} · 约 ${s.minutes} 分钟 · 目标 RPE ${s.rpe}\n${s.exercises.map((x) => `- ${x.label}：${x.sets} 组${x.reps ? ` × ${x.reps} 次` : ''}${x.seconds ? ` × ${x.seconds} 秒` : ''}${x.minutes ? ` ${x.minutes} 分钟` : ''}${x.distanceKm ? ` ${x.distanceKm} 公里` : ''}${x.restSec ? `，组间休息 ${x.restSec} 秒` : ''}${x.note ? `（${x.note}）` : ''}`).join('\n')}\n\n完成后会按计划自动记一笔训练，实际做的不一样可以到健康页修改。`;
        const task = await createFitnessSessionTask(c, {
          title: `训练 · ${s.title}`.slice(0, 200), notes, dueDate: due, kind: v.mode === 'repeat' ? 'habit' : 'todo',
          ...(v.mode === 'repeat' ? { repeat: { every: 'week', weekdays: [s.weekday] } } : {}),
          meta: { minutes: s.minutes, activity: 'strength', fitnessSession: { key, goalId: g.id, index: i, title: s.title, place: s.place, minutes: s.minutes, rpe: s.rpe,
            exercises: s.exercises.map((x) => ({ exerciseId: x.exerciseId, sets: Array.from({ length: x.sets }, () => ({ ...(x.reps ? { reps: x.reps } : {}), ...(x.seconds ? { seconds: x.seconds } : {}) })), ...(x.minutes ? { minutes: x.minutes } : {}), ...(x.distanceKm ? { distanceKm: x.distanceKm } : {}) })) } },
        });
        created.push(task.id);
      }
      return { created: created.length, skipped, ids: created };
    });
  });
};

/** Text for the chat agent: training load and every active goal's checks, computed by code. */
export async function fitnessText(db: Queryable) {
  const inputs = await goalInputs(db);
  const goals = await rows<GoalRow>(db, "SELECT *, start_date::text AS start_date, deadline::text AS deadline FROM fitness_goals WHERE status='active' ORDER BY created_at DESC LIMIT 5");
  const goalLines = goals.map((g) => {
    const r = reviewFor(g.kind, inputs);
    return `健身目标「${g.title}」（${goalKinds[g.kind].label}，每周 ${g.days_per_week} 天）对照得分 ${r.score ?? '—'}：\n${checksText(r)}${g.plan ? `\n计划：${g.plan.sessions.map((s: PlanSession) => `${weekdayLabel[s.weekday]} ${s.title}（${s.exercises.map((x) => x.label).join('、')}）`).join('；')}` : '\n还没有训练计划（可以在健康页「目标」里生成）'}`;
  });
  return `${trainingText(inputs.state.summary, inputs.state.sessions)}${inputs.state.body.source === 'reference' ? '\n（没有体重记录，按 65 公斤参考值计算自重容量和消耗）' : ''}\n${goalLines.join('\n') || '还没有健身目标'}`;
}

export type { SessionRecord };
