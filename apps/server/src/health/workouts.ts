/**
 * Structured workouts (exercises, sets, reps, weight, time, distance, floors) stored as journal entries of kind
 * 'workout', so the day aggregates, the journal and older readers keep working. The computed load is stored beside the
 * input as a snapshot; readers recompute it from `exercises` (health/training.ts).
 */
import { z } from 'zod';
import { one, rows, type Queryable } from '../db.js';
import { HttpError } from '../http.js';
import { catalogue, exerciseById, matchExercise, placeLabel, sessionFromEntry, sessionLoad, type Place, type SessionRecord, type WorkoutInput } from './training.js';

const num = (max: number) => z.number().finite().nonnegative().max(max).nullable().optional();
export const setSchema = z.object({ reps: num(1000), weightKg: num(1000), seconds: num(36000) });
export const exerciseSchema = z.object({
  exerciseId: z.string().max(60).nullable().optional(), name: z.string().trim().max(60).nullable().optional(),
  sets: z.array(setSchema).max(50).default([]), minutes: num(1440), distanceKm: num(500), floors: num(2000),
}).refine((x) => x.exerciseId || x.name, '每个动作需要名称').refine((x) => !x.exerciseId || exerciseById(x.exerciseId), '动作不在动作库里');
export const workoutSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), title: z.string().trim().max(200).optional(),
  place: z.enum(['gym', 'home', 'outdoor']).nullable().optional(), minutes: num(1440), rpe: z.number().min(1).max(10).nullable().optional(),
  note: z.string().max(2000).optional(), exercises: z.array(exerciseSchema).min(1, '至少记录一个动作').max(40),
});
export type WorkoutBody = z.infer<typeof workoutSchema>;

/** Body weight for load: the latest measurement, else the profile, else a stated 65 kg reference. */
export async function bodyWeight(db: Queryable): Promise<{ kg: number; source: 'measurement' | 'profile' | 'reference' }> {
  const m = await one<{ value: number }>(db, "SELECT value FROM health_metrics WHERE metric='weight_kg' AND value > 0 ORDER BY day DESC, recorded_at DESC LIMIT 1");
  if (m && Number.isFinite(m.value) && m.value > 0) return { kg: m.value, source: 'measurement' };
  const p = await one<{ kg: unknown }>(db, "SELECT value->'weightKg' AS kg FROM settings WHERE key='health_profile'");
  if (typeof p?.kg === 'number' && Number.isFinite(p.kg) && p.kg > 0) return { kg: p.kg, source: 'profile' };
  return { kg: 65, source: 'reference' };
}

/** Exercises with catalogue ids resolved from names where possible, empty sets dropped. */
export function normalizeExercises(list: WorkoutBody['exercises']) {
  return list.map((x) => {
    const def = (x.exerciseId && exerciseById(x.exerciseId)) || (x.name ? matchExercise(x.name) : null);
    const sets = (x.sets ?? []).filter((s) => (s.reps ?? 0) > 0 || (s.seconds ?? 0) > 0).map((s) => ({ ...(s.reps ? { reps: s.reps } : {}), ...(s.weightKg ? { weightKg: s.weightKg } : {}), ...(s.seconds ? { seconds: s.seconds } : {}) }));
    return { exerciseId: def?.id ?? null, name: def?.label ?? x.name ?? '其他', sets, ...(x.minutes ? { minutes: x.minutes } : {}), ...(x.distanceKm ? { distanceKm: x.distanceKm } : {}), ...(x.floors ? { floors: x.floors } : {}) };
  });
}

/** The old single-activity field, for readers that only know `activity` (journal, reports, imports). */
function legacyActivity(exercises: ReturnType<typeof normalizeExercises>) {
  const defs = exercises.map((x) => (x.exerciseId ? exerciseById(x.exerciseId) : undefined));
  if (defs.some((d) => d && (d.category === 'strength' || d.category === 'bodyweight'))) return 'strength';
  const first = defs.find(Boolean);
  const map: Record<string, string> = { rowing_machine: 'rowing', stair_climbing: 'other', stair_machine: 'other', spin_bike: 'cycling' };
  return first ? map[first.id] ?? first.id : 'other';
}

export function autoTitle(place: Place | null | undefined, exercises: ReturnType<typeof normalizeExercises>) {
  const names = exercises.map((x) => x.name).slice(0, 3).join('、');
  return `${place ? `${placeLabel[place]} · ` : ''}${names}${exercises.length > 3 ? ` 等 ${exercises.length} 个动作` : ''}`.slice(0, 200);
}

/** Journal row fields for a workout, with the load computed now. */
export async function workoutEntry(db: Queryable, input: WorkoutBody, source = 'manual') {
  const exercises = normalizeExercises(input.exercises);
  if (!exercises.length) throw new HttpError(400, 'WORKOUT_EMPTY', '至少记录一个动作');
  const body = await bodyWeight(db);
  const load = sessionLoad({ place: input.place, minutes: input.minutes, rpe: input.rpe, exercises } as WorkoutInput, body.kg);
  if (!(load.minutes > 0)) throw new HttpError(400, 'WORKOUT_MINUTES', '写上时长，或者至少一组次数、距离或楼层，才能计算训练量');
  const rpe = input.rpe ?? null;
  const data = {
    place: input.place ?? null, exercises, minutes: load.minutes, rpe,
    // 1–5 intensity for older readers, from CR-10.
    intensity: rpe === null ? 3 : Math.min(5, Math.max(1, Math.round((rpe - 2) / 1.5) + 1)),
    activity: legacyActivity(exercises), kcal: load.kcal, distanceKm: load.distanceKm || undefined,
    load: { volumeKg: load.volumeKg, sets: load.sets, reps: load.reps, sessionLoad: load.load, kcal: load.kcal, bodyKg: body.kg, bodySource: body.source, minutesEstimated: load.minutesEstimated },
    kcalEstimate: { method: 'MET', weightKg: body.kg, weightSource: body.source === 'reference' ? 'reference' : 'profile' },
    source,
  };
  return { title: input.title || autoTitle(input.place, exercises), body: input.note ?? '', data, load, bodyWeight: body };
}

/** Workout sessions from `from` to `to`, newest first, with load recomputed. */
export async function loadSessions(db: Queryable, from: string, to: string): Promise<{ sessions: SessionRecord[]; body: Awaited<ReturnType<typeof bodyWeight>> }> {
  const body = await bodyWeight(db);
  const list = await rows<{ id: string; date: string; title: string; data: any }>(db, "SELECT id, entry_date::text AS date, title, data FROM journal_entries WHERE kind='workout' AND entry_date BETWEEN $1 AND $2 ORDER BY entry_date DESC, created_at DESC", [from, to]);
  return { sessions: list.map((e) => sessionFromEntry(e, body.kg)), body };
}

export const catalogueView = () => catalogue.map(({ aliases: _a, ...e }) => e);
