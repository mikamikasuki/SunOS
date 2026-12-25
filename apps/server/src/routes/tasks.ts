import { z } from 'zod';
import { clientOperation, checkClientBase } from '../client-operations.js';
import { one, rows, tx, type Queryable } from '../db.js';
import { addDays, dateString, HttpError, idParam, isCalendarDate, notFound, parse, today, uuid, type Route } from '../http.js';
import { anniversary, daysBetween, nextDate, type Repeat } from '../lifestyle/kits.js';

interface TaskRow {
  id: string; title: string; notes: string; status: 'todo' | 'done'; priority: number; due_date: string | null;
  map_id: string | null; node_id: string | null; source: string; completed_at: string | null; created_at: string; map_title?: string | null;
  kind: 'todo' | 'habit' | 'deadline' | 'anniversary'; kit: string | null; repeat: Repeat | null; series_id: string | null; meta: Record<string, any>;
}

export type TaskValue = 'compound' | 'maintain' | 'consume';
/**
 * What a to-do builds up: the person's own choice, else a code default for the clear cases. A to-do on a map moves a goal
 * or a skill forward, and a habit builds health, so both compound; everything else stays unclassified rather than guessed.
 */
export function taskValue(t: Pick<TaskRow, 'map_id' | 'kind' | 'meta'>): { value: TaskValue | null; auto: boolean } {
  const own = t.meta?.value;
  if (own === 'compound' || own === 'maintain' || own === 'consume') return { value: own, auto: false };
  if (t.map_id || t.kind === 'habit') return { value: 'compound', auto: true };
  return { value: null, auto: true };
}

export function toTask(t: TaskRow) {
  const now = today();
  const extra = t.kind === 'anniversary' && typeof t.meta?.since === 'string' && isCalendarDate(t.meta.since) ? { anniversary: anniversary(t.meta.since, now) } : t.kind === 'deadline' && t.due_date ? { daysLeft: daysBetween(now, t.due_date) } : {};
  return { id: t.id, title: t.title, notes: t.notes, status: t.status, priority: t.priority, dueDate: t.due_date, mapId: t.map_id, nodeId: t.node_id, mapTitle: t.map_title ?? null, source: t.source, completedAt: t.completed_at, createdAt: t.created_at,
    kind: t.kind ?? 'todo', valueKind: taskValue(t).value, valueAuto: taskValue(t).auto, kit: t.kit ?? null, repeat: t.repeat ?? null, seriesId: t.series_id ?? null, meta: t.meta ?? {}, streak: Number(t.meta?.streak ?? 0), ...extra };
}

const repeatSchema = z.object({ every: z.enum(['day', 'week', 'month', 'year']), interval: z.number().int().min(1).max(52).optional(), weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional() });
const taskMeta = z.object({
  since: dateString.optional(), repeatAnchor: dateString.optional(), streak: z.number().int().nonnegative().max(2_147_483_647).optional(),
  logWorkout: z.boolean().optional(), minutes: z.number().nonnegative().optional(), activity: z.string().optional(),
  invest: z.number().optional(), waterGoal: z.number().nonnegative().optional(),
  // 复利 / 维护 / 消耗, set by the person; null clears it back to the code default (taskValue).
  value: z.enum(['compound', 'maintain', 'consume']).nullable().optional(),
}).passthrough();

/**
 * Habits that were not done on their day move to their next scheduled day and lose their streak, so the 今天 list
 * shows today's habits instead of a pile of overdue copies. Anniversaries always point at the next one.
 */
export async function rollHabits(db: { query: (q: string, p?: unknown[]) => Promise<any> }) {
  const now = today();
  const stale = (await db.query("SELECT id, due_date::text AS due, repeat, meta->>'repeatAnchor' AS anchor FROM tasks WHERE status='todo' AND kind='habit' AND repeat IS NOT NULL AND due_date < $1", [now])).rows as { id: string; due: string; repeat: Repeat; anchor: string | null }[];
  for (const t of stale) {
    if (!repeatSchema.safeParse(t.repeat).success) continue;
    const anchor = t.anchor && isCalendarDate(t.anchor) ? t.anchor : t.due;
    await db.query("UPDATE tasks SET due_date=$2, meta = meta || $5::jsonb, updated_at=now() WHERE id=$1 AND status='todo' AND kind='habit' AND due_date=$3 AND repeat=$4::jsonb", [t.id, nextDate(t.repeat, anchor, now, true), t.due, JSON.stringify(t.repeat), JSON.stringify({ streak: 0, repeatAnchor: anchor })]);
  }
  const annis = (await db.query("SELECT id, meta->>'since' AS since FROM tasks WHERE status='todo' AND kind='anniversary' AND meta ? 'since' AND (due_date IS NULL OR due_date < $1)", [now])).rows as { id: string; since: string }[];
  for (const a of annis) if (isCalendarDate(a.since)) await db.query("UPDATE tasks SET due_date=$2 WHERE id=$1 AND status='todo' AND kind='anniversary' AND meta->>'since'=$3 AND (due_date IS NULL OR due_date < $4)", [a.id, anniversary(a.since, now).nextAnniversary, a.since, now]);
}

export const taskSelect = 'SELECT t.*, m.title AS map_title FROM tasks t LEFT JOIN maps m ON m.id = t.map_id';

const taskFields = {
  title: z.string().min(1).max(200),
  notes: z.string(),
  priority: z.number().int().min(0).max(3),
  dueDate: dateString.nullable(),
  mapId: uuid.nullable(),
  kind: z.enum(['todo', 'habit', 'deadline', 'anniversary']),
  repeat: repeatSchema.nullable(),
  meta: taskMeta,
};
const taskInput = z.object({ ...taskFields, notes: taskFields.notes.default(''), priority: taskFields.priority.default(0), dueDate: taskFields.dueDate.optional(), mapId: taskFields.mapId.optional(), kind: taskFields.kind.default('todo'), repeat: taskFields.repeat.optional(), meta: taskFields.meta.default({}) });
// PATCH must not inherit defaults, or omitted fields would be reset.
const taskPatch = z.object(taskFields).partial();

async function insertTask(db: Queryable, input: z.infer<typeof taskInput>) {
  if (input.mapId && !await one(db, 'SELECT id FROM maps WHERE id=$1 FOR KEY SHARE', [input.mapId])) throw notFound('地图');
  const since = input.meta.since;
  if (input.kind === 'anniversary' && !since) throw new HttpError(400, 'ANNIVERSARY_DATE', '纪念日需要填开始的那一天');
  const due = input.kind === 'anniversary' ? anniversary(since!, today()).nextAnniversary : input.dueDate ?? (input.repeat ? today() : null);
  const repeat = input.kind === 'anniversary' ? { every: 'year' as const } : input.repeat ?? null;
  // Keep the original calendar day before any monthly/yearly occurrence can be clamped.
  // Anniversaries use `since` as their source anchor in onComplete; ordinary repeats
  // store the first due date so every later occurrence can recover the intended day.
  const meta = repeat && input.kind !== 'anniversary' && due
    ? { ...input.meta, repeatAnchor: input.meta.repeatAnchor ?? due }
    : input.meta;
  const task = await one<TaskRow>(db, 'INSERT INTO tasks(title,notes,priority,due_date,map_id,kind,repeat,meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',
    [input.title, input.notes, input.priority, due, input.mapId ?? null, input.kind, repeat ? JSON.stringify(repeat) : null, JSON.stringify(meta)]);
  return toTask(task!);
}

/** Shared creation contract for the HTTP route and transactional assistant actions. */
export async function createTask(db: Queryable, payload: unknown) {
  const input = parse(taskInput, payload);
  if (Object.hasOwn(input.meta, 'fitnessSession')) {
    throw new HttpError(400, 'TASK_FITNESS_SESSION_TRUSTED_ONLY', 'fitnessSession 只能由健身目标计划创建；请从健康页的训练计划添加任务');
  }
  return insertTask(db, input);
}

/** Create a planned workout task from the trusted fitness-goal flow. */
export async function createFitnessSessionTask(db: Queryable, payload: unknown) {
  return insertTask(db, parse(taskInput, payload));
}

/**
 * Completing a repeating item creates its next occurrence in the same series and carries the streak forward; 薄肌
 * items log a workout and 定投 items log the amount in the journal.
 */
async function onComplete(c: { query: (q: string, p?: unknown[]) => Promise<any> }, t: TaskRow) {
  const now = today();
  const meta = t.meta ?? {};
  const onTime = !t.due_date || t.due_date >= now;
  const streak = t.kind === 'habit' ? (onTime ? Number(meta.streak ?? 0) + 1 : 1) : 0;
  if (t.kind === 'habit') await c.query("UPDATE tasks SET meta = meta || $2::jsonb WHERE id=$1", [t.id, JSON.stringify({ streak })]);
  const kit: { enabled: boolean } | undefined = t.kit ? (await c.query('SELECT enabled FROM lifestyle_kits WHERE id=$1', [t.kit])).rows[0] : undefined;
  if (t.repeat && kit?.enabled !== false) {
    const original = !meta.repeatAnchor && t.series_id ? (await c.query('SELECT due_date::text AS due FROM tasks WHERE id=$1', [t.series_id])).rows[0]?.due : null;
    const anchor = typeof meta.repeatAnchor === 'string' && isCalendarDate(meta.repeatAnchor) ? meta.repeatAnchor : original && isCalendarDate(original) ? original : t.due_date ?? now;
    const from = t.due_date && t.due_date > now ? t.due_date : now;
    const next = t.kind === 'anniversary' && meta.since ? nextDate({ every: 'year' }, meta.since, from) : nextDate(t.repeat, anchor, from);
    await c.query('INSERT INTO tasks(title,notes,priority,due_date,map_id,node_id,source,kind,kit,repeat,series_id,meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [t.title, t.kit === 'sam' ? t.notes.replace(/- \[x\]/g, '- [ ]') : t.notes, t.priority, next, t.map_id, t.node_id, t.source, t.kind, t.kit, JSON.stringify(t.repeat), t.series_id ?? t.id, JSON.stringify({ ...meta, streak, repeatAnchor: anchor })]);
  }
  if (t.kit === 'boji' && meta.logWorkout) {
    await c.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'workout',$2,'',$3)", [now, t.title.replace(/^薄肌 · /, ''), JSON.stringify({ activity: meta.activity ?? 'strength', minutes: meta.minutes ?? 10, intensity: 3, source: 'kit:boji' })]);
  }
  // A planned training session (健身目标 → 待办) logs the planned workout; the person edits it on the health page when
  // what they did differs.
  if (meta.fitnessSession && Array.isArray(meta.fitnessSession.exercises) && meta.fitnessSession.exercises.length) {
    const { workoutEntry, workoutSchema } = await import('../health/workouts.js');
    const s = meta.fitnessSession;
    const input = workoutSchema.safeParse({ title: s.title ? `${String(s.title).slice(0, 180)}（按计划）` : undefined, place: s.place ?? null, minutes: s.minutes ?? null, rpe: s.rpe ?? null, exercises: s.exercises });
    if (input.success) {
      const entry = await workoutEntry(c as Queryable, input.data, 'plan');
      await c.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'workout',$2,'',$3)", [now, entry.title, JSON.stringify({ ...entry.data, taskId: t.id })]);
    }
  }
  if (t.kit === 'dingtou' && meta.invest) {
    await c.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'money',$2,'',$3)", [now, `定投：${meta.target ?? ''}`, JSON.stringify({ direction: 'invest', amount: Number(meta.invest), category: '定投', source: 'kit:dingtou' })]);
  }
}

/** Complete the selected water occurrence inside the caller's kit-locked transaction. */
export async function completeWaterHabit(c: Queryable, id: string, day: string): Promise<boolean> {
  const current = await one<TaskRow>(c, "SELECT * FROM tasks WHERE id=$1 AND kit='dashui' AND status='todo' AND due_date <= $2 FOR UPDATE", [id, day]);
  if (!current) return false;
  parse(taskMeta, current.meta ?? {});
  if (current.repeat) parse(repeatSchema, current.repeat);
  const updated = await one<TaskRow>(c, "UPDATE tasks SET status='done',completed_at=coalesce(completed_at,now()),updated_at=now() WHERE id=$1 RETURNING *", [id]);
  if (current.node_id) await c.query("UPDATE map_nodes SET status='done',updated_at=now() WHERE id=$1", [current.node_id]);
  await onComplete(c, updated!);
  return true;
}

export const taskRoutes: Route = (app, { db }) => {
  app.get('/api/tasks', async (req) => {
    const { view = 'open' } = req.query as { view?: string };
    const now = today();
    await rollHabits(db);
    const where: Record<string, [string, unknown[]]> = {
      habits: ["t.status='todo' AND t.kind='habit'", []],
      dates: ["t.status='todo' AND t.kind IN ('deadline','anniversary')", []],
      open: ["t.status='todo'", []],
      today: ["t.status='todo' AND t.due_date <= $1", [now]],
      upcoming: ["t.status='todo' AND t.due_date > $1", [now]],
      someday: ["t.status='todo' AND t.due_date IS NULL", []],
      done: ["t.status='done' AND t.completed_at > now() - interval '30 days'", []],
    };
    const [clause, params] = where[view] ?? where.open;
    const order = view === 'done' ? 't.completed_at DESC' : view === 'habits' ? 't.kit NULLS LAST, t.due_date ASC, t.created_at' : 't.due_date ASC NULLS LAST, t.priority DESC, t.created_at DESC';
    const items = await rows<TaskRow>(db, `${taskSelect} WHERE ${clause} ORDER BY ${order}`, params);
    const counts = await one<Record<string, number>>(db, `SELECT
      count(*) FILTER (WHERE status='todo')::int open,
      count(*) FILTER (WHERE status='todo' AND due_date <= $1)::int today,
      count(*) FILTER (WHERE status='todo' AND due_date > $1)::int upcoming,
      count(*) FILTER (WHERE status='todo' AND due_date IS NULL)::int someday,
      count(*) FILTER (WHERE status='todo' AND kind='habit')::int habits,
      count(*) FILTER (WHERE status='todo' AND kind IN ('deadline','anniversary'))::int dates,
      count(*) FILTER (WHERE status='done' AND completed_at > now() - interval '30 days')::int done FROM tasks`, [now]);
    return { items: items.map(toTask), counts };
  });

  app.get('/api/tasks/:id', async (req) => {
    const task = await one<TaskRow>(db, `${taskSelect} WHERE t.id=$1`, [parse(idParam, req.params).id]);
    if (!task) throw notFound('任务');
    return toTask(task);
  });

  app.post('/api/tasks', async (req) => {
    const opId = parse(z.object({ opId: uuid.optional() }), req.body).opId;
    const input = parse(taskInput, req.body);
    return clientOperation(db, opId, 'tasks.create', input, (c) => createTask(c, input));
  });

  app.post('/api/tasks/batch', async (req) => {
    const input = parse(z.object({ items: z.array(taskInput), requestId: uuid.optional() }), req.body);
    if (input.items.some((item) => Object.hasOwn(item.meta, 'fitnessSession'))) {
      throw new HttpError(400, 'TASK_FITNESS_SESSION_TRUSTED_ONLY', '批量任务不能包含 fitnessSession；请从健身目标计划添加训练任务');
    }
    const items = await tx(db, async (c) => {
      if (input.requestId) {
        await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`task-batch:${input.requestId}`]);
        const prior = await one<{ output: ReturnType<typeof toTask>[]; same: boolean }>(c, 'SELECT output, input=$2::jsonb AS same FROM task_batch_receipts WHERE request_id=$1', [input.requestId, JSON.stringify(input.items)]);
        if (prior) {
          if (!prior.same) throw new HttpError(409, 'TASK_BATCH_CONFLICT', '这次保存的内容已变化，请重新提交');
          return prior.output;
        }
      }
      const created = [];
      for (const item of input.items) created.push(await insertTask(c, item));
      if (input.requestId) await c.query('INSERT INTO task_batch_receipts(request_id,input,output) VALUES ($1,$2,$3)', [input.requestId, JSON.stringify(input.items), JSON.stringify(created)]);
      return created;
    });
    return { items };
  });

  app.patch('/api/tasks/:id', async (req) => {
    const { id } = parse(idParam, req.params);
    const input = parse(taskPatch.extend({ status: z.enum(['todo', 'done']).optional(), snoozeDays: z.number().int().min(1).max(30).optional() }), req.body);
    const control = parse(z.object({ opId: uuid.optional(), _base: z.record(z.string(), z.unknown()).optional() }), req.body);
    return clientOperation(db, control.opId, `tasks.patch:${id}`, { input, base: control._base }, async (c) => {
      const owner = await one<{ kit: string | null }>(c, 'SELECT kit FROM tasks WHERE id=$1', [id]);
      if (owner?.kit) await c.query('SELECT id FROM lifestyle_kits WHERE id=$1 FOR UPDATE', [owner.kit]);
      const current = await one<TaskRow>(c, 'SELECT * FROM tasks WHERE id=$1 FOR UPDATE', [id]);
      if (!current) throw notFound('任务');
      checkClientBase(toTask(current), control._base, Boolean(control.opId), Object.keys(input).flatMap((field) => field === 'snoozeDays' ? ['dueDate'] : field === 'status' ? ['status', 'repeat', 'dueDate', 'meta'] : [field]));
      const status = input.status ?? current.status;
      const due = input.snoozeDays ? addDays(today(), input.snoozeDays) : input.dueDate === undefined ? current.due_date : input.dueDate;
      const meta = { ...current.meta, ...input.meta };
      if (input.meta && Object.hasOwn(input.meta, 'fitnessSession') && JSON.stringify(input.meta.fitnessSession) !== JSON.stringify(current.meta?.fitnessSession)) {
        throw new HttpError(400, 'TASK_FITNESS_SESSION_IMMUTABLE', 'fitnessSession 不能通过任务编辑添加或修改；请从健身目标计划管理训练');
      }
      if ((input.repeat !== undefined && JSON.stringify(input.repeat) !== JSON.stringify(current.repeat)) || (input.dueDate !== undefined && input.dueDate !== current.due_date)) meta.repeatAnchor = due ?? today();
      if (status === 'done' && current.status !== 'done') parse(taskMeta, meta);
      const updated = await one<TaskRow>(c, `UPDATE tasks SET title=$2, notes=$3, priority=$4, due_date=$5, status=$6, completed_at=CASE WHEN $6='done' THEN coalesce(completed_at, now()) ELSE NULL END, repeat=$7, meta=$8, kind=$9, map_id=$10, updated_at=now() WHERE id=$1 RETURNING *`,
        [id, input.title ?? current.title, input.notes ?? current.notes, input.priority ?? current.priority, due, status, input.repeat === undefined ? (current.repeat ? JSON.stringify(current.repeat) : null) : input.repeat ? JSON.stringify(input.repeat) : null, JSON.stringify(meta), input.kind ?? current.kind, input.mapId === undefined ? current.map_id : input.mapId]);
      if (current.node_id && input.status && input.status !== current.status) {
        await c.query('UPDATE map_nodes SET status=$2, updated_at=now() WHERE id=$1', [current.node_id, input.status === 'done' ? 'done' : 'doing']);
      }
      if (input.status === 'done' && current.status !== 'done') {
        if (updated!.repeat) parse(repeatSchema, updated!.repeat);
        await onComplete(c, updated!);
      }
      return toTask((await one<TaskRow>(c, `${taskSelect} WHERE t.id=$1`, [id]))!);
    });
  });

  app.delete('/api/tasks/:id', async (req) => {
    await db.query('DELETE FROM tasks WHERE id=$1', [parse(idParam, req.params).id]);
    return { ok: true };
  });
};
