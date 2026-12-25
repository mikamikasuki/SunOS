/**
 * 训练负荷: exercise catalogue, per-session load and the weekly picture, all computed by code. A model never produces
 * these numbers; it only reads them.
 *
 * Per session:
 * - volume load (kg): Σ reps × (external weight + body-weight share × body weight). The body-weight share of push-ups,
 *   pull-ups and similar moves follows the force-plate figures in Ebben et al. 2011 and Suprak et al. 2011, rounded.
 * - hard sets per muscle: 1 for each primary muscle, 0.5 for each secondary one.
 * - energy (kcal): net of rest, (MET − 1) × kg × hours, as health/model.ts. Running and walking with a distance use the
 *   ACSM metabolic equations for the speed; other exercises use Compendium of Physical Activities values (Ainsworth
 *   2011), scaled by the session's effort.
 * - session load (AU): session RPE (CR-10) × minutes (Foster et al. 2001).
 * - estimated 1RM: Epley, for sets of 1–12 reps with an external weight.
 *
 * Over time:
 * - acute load = last 7 days; chronic load = the average week of the last 28 days. Their ratio is shown only once the
 *   person has 28 days of history; 0.8–1.3 is where load is changing gradually (Gabbett 2016). It describes how fast
 *   load is changing, not an injury forecast.
 * - monotony = mean daily load / its standard deviation over 7 days (rest days count as 0); strain = weekly load ×
 *   monotony (Foster 1998). Monotony above 2 means nearly every day looks the same.
 */

export type Category = 'strength' | 'bodyweight' | 'cardio' | 'mobility' | 'sport';
export type Place = 'gym' | 'home' | 'outdoor';
export type Muscle = 'chest' | 'back' | 'shoulders' | 'biceps' | 'triceps' | 'quads' | 'hamstrings' | 'glutes' | 'calves' | 'core';
export type Mode = 'weight' | 'reps' | 'time' | 'distance' | 'floors';

export interface ExerciseDef {
  id: string; label: string; category: Category; places: Place[]; mode: Mode; met: number;
  primary: Muscle[]; secondary?: Muscle[];
  /** Share of body weight moved per rep, for body-weight moves and those where the body moves with the load. */
  bodyShare?: number;
  /** ACSM equation for distance-based exercises. */
  gait?: 'run' | 'walk';
  aliases?: string[];
}

export const muscleLabel: Record<Muscle, string> = { chest: '胸', back: '背', shoulders: '肩', biceps: '二头', triceps: '三头', quads: '股四头', hamstrings: '腘绳肌', glutes: '臀', calves: '小腿', core: '核心' };
export const placeLabel: Record<Place, string> = { gym: '健身房', home: '居家', outdoor: '户外' };
export const categoryLabel: Record<Category, string> = { strength: '器械与自由重量', bodyweight: '自重', cardio: '有氧', mobility: '拉伸与灵活性', sport: '球类与运动' };

const G: Place[] = ['gym'], H: Place[] = ['home'], O: Place[] = ['outdoor'], GH: Place[] = ['gym', 'home'], ALL: Place[] = ['gym', 'home', 'outdoor'];

export const catalogue: ExerciseDef[] = [
  // Free weights and machines
  { id: 'barbell_squat', label: '杠铃深蹲', category: 'strength', places: G, mode: 'weight', met: 6.0, primary: ['quads', 'glutes'], secondary: ['hamstrings', 'core'], bodyShare: 0.7, aliases: ['深蹲', '杠铃深蹲', 'squat'] },
  { id: 'deadlift', label: '硬拉', category: 'strength', places: G, mode: 'weight', met: 6.0, primary: ['hamstrings', 'glutes', 'back'], secondary: ['quads', 'core'], aliases: ['硬拉', 'deadlift'] },
  { id: 'romanian_deadlift', label: '罗马尼亚硬拉', category: 'strength', places: GH, mode: 'weight', met: 5.0, primary: ['hamstrings', 'glutes'], secondary: ['back'], aliases: ['罗马尼亚硬拉', 'RDL'] },
  { id: 'bench_press', label: '卧推', category: 'strength', places: G, mode: 'weight', met: 5.0, primary: ['chest'], secondary: ['triceps', 'shoulders'], aliases: ['卧推', '杠铃卧推', 'bench'] },
  { id: 'incline_db_press', label: '上斜哑铃卧推', category: 'strength', places: GH, mode: 'weight', met: 5.0, primary: ['chest'], secondary: ['shoulders', 'triceps'], aliases: ['上斜卧推', '哑铃卧推'] },
  { id: 'overhead_press', label: '站姿推举', category: 'strength', places: GH, mode: 'weight', met: 5.0, primary: ['shoulders'], secondary: ['triceps', 'core'], aliases: ['推举', '肩推', '哑铃推举'] },
  { id: 'lat_pulldown', label: '高位下拉', category: 'strength', places: G, mode: 'weight', met: 4.0, primary: ['back'], secondary: ['biceps'], aliases: ['下拉', '高位下拉'] },
  { id: 'seated_row', label: '坐姿划船', category: 'strength', places: G, mode: 'weight', met: 4.0, primary: ['back'], secondary: ['biceps'], aliases: ['划船', '坐姿划船', '器械划船'] },
  { id: 'db_row', label: '哑铃划船', category: 'strength', places: GH, mode: 'weight', met: 4.5, primary: ['back'], secondary: ['biceps'], aliases: ['单臂划船', '哑铃划船'] },
  { id: 'leg_press', label: '腿举', category: 'strength', places: G, mode: 'weight', met: 5.0, primary: ['quads', 'glutes'], aliases: ['腿举', '倒蹬'] },
  { id: 'leg_curl', label: '腿弯举', category: 'strength', places: G, mode: 'weight', met: 4.0, primary: ['hamstrings'], aliases: ['腿弯举', '勾腿'] },
  { id: 'leg_extension', label: '腿屈伸', category: 'strength', places: G, mode: 'weight', met: 4.0, primary: ['quads'], aliases: ['腿屈伸', '坐姿伸腿'] },
  { id: 'hip_thrust', label: '臀推', category: 'strength', places: GH, mode: 'weight', met: 4.5, primary: ['glutes'], secondary: ['hamstrings'], aliases: ['臀推', '臀桥'] },
  { id: 'chest_fly', label: '器械夹胸', category: 'strength', places: G, mode: 'weight', met: 4.0, primary: ['chest'], aliases: ['夹胸', '飞鸟', '蝴蝶机'] },
  { id: 'lateral_raise', label: '侧平举', category: 'strength', places: GH, mode: 'weight', met: 3.5, primary: ['shoulders'], aliases: ['侧平举'] },
  { id: 'biceps_curl', label: '弯举', category: 'strength', places: GH, mode: 'weight', met: 3.5, primary: ['biceps'], aliases: ['弯举', '二头弯举', '哑铃弯举'] },
  { id: 'triceps_pushdown', label: '绳索下压', category: 'strength', places: G, mode: 'weight', met: 3.5, primary: ['triceps'], aliases: ['下压', '三头下压'] },
  { id: 'goblet_squat', label: '高脚杯深蹲', category: 'strength', places: GH, mode: 'weight', met: 5.0, primary: ['quads', 'glutes'], secondary: ['core'], bodyShare: 0.7, aliases: ['高脚杯深蹲', '哑铃深蹲'] },
  { id: 'calf_raise', label: '提踵', category: 'strength', places: ALL, mode: 'weight', met: 3.5, primary: ['calves'], bodyShare: 1.0, aliases: ['提踵'] },
  { id: 'kettlebell_swing', label: '壶铃摆荡', category: 'strength', places: GH, mode: 'weight', met: 8.0, primary: ['glutes', 'hamstrings'], secondary: ['core', 'back'], aliases: ['壶铃'] },
  // Body weight
  { id: 'pushup', label: '俯卧撑', category: 'bodyweight', places: ALL, mode: 'reps', met: 3.8, primary: ['chest', 'triceps'], secondary: ['shoulders', 'core'], bodyShare: 0.64, aliases: ['俯卧撑'] },
  { id: 'bodyweight_squat', label: '徒手深蹲', category: 'bodyweight', places: ALL, mode: 'reps', met: 5.0, primary: ['quads', 'glutes'], bodyShare: 0.7, aliases: ['徒手深蹲', '自重深蹲'] },
  { id: 'lunge', label: '弓步蹲', category: 'bodyweight', places: ALL, mode: 'reps', met: 4.0, primary: ['quads', 'glutes'], secondary: ['hamstrings'], bodyShare: 0.7, aliases: ['弓步', '弓步蹲'] },
  { id: 'bulgarian_split_squat', label: '保加利亚分腿蹲', category: 'bodyweight', places: ALL, mode: 'reps', met: 5.0, primary: ['quads', 'glutes'], bodyShare: 0.8, aliases: ['保加利亚', '分腿蹲'] },
  { id: 'pullup', label: '引体向上', category: 'bodyweight', places: ALL, mode: 'reps', met: 8.0, primary: ['back', 'biceps'], bodyShare: 1.0, aliases: ['引体', '引体向上'] },
  { id: 'dip', label: '双杠臂屈伸', category: 'bodyweight', places: ['gym', 'outdoor'], mode: 'reps', met: 8.0, primary: ['triceps', 'chest'], bodyShare: 0.95, aliases: ['臂屈伸', '双杠'] },
  { id: 'glute_bridge', label: '臀桥（自重）', category: 'bodyweight', places: ALL, mode: 'reps', met: 3.5, primary: ['glutes'], secondary: ['hamstrings'], bodyShare: 0.5, aliases: ['自重臀桥'] },
  { id: 'burpee', label: '波比跳', category: 'bodyweight', places: ALL, mode: 'reps', met: 8.0, primary: ['quads', 'chest'], secondary: ['core', 'shoulders'], bodyShare: 0.7, aliases: ['波比'] },
  { id: 'crunch', label: '卷腹', category: 'bodyweight', places: ALL, mode: 'reps', met: 3.8, primary: ['core'], bodyShare: 0.3, aliases: ['卷腹', '仰卧起坐'] },
  { id: 'plank', label: '平板支撑', category: 'bodyweight', places: ALL, mode: 'time', met: 3.8, primary: ['core'], aliases: ['平板', '平板支撑'] },
  { id: 'mountain_climber', label: '登山跑', category: 'bodyweight', places: ALL, mode: 'time', met: 8.0, primary: ['core'], secondary: ['quads', 'shoulders'], aliases: ['登山跑'] },
  // Cardio
  { id: 'running', label: '跑步', category: 'cardio', places: ['gym', 'outdoor'], mode: 'distance', met: 9.0, primary: [], gait: 'run', aliases: ['跑步', '慢跑', '跑'] },
  { id: 'walking', label: '快走', category: 'cardio', places: ALL, mode: 'distance', met: 4.3, primary: [], gait: 'walk', aliases: ['走路', '步行', '快走'] },
  { id: 'stair_climbing', label: '爬楼梯', category: 'cardio', places: ['home', 'outdoor'], mode: 'floors', met: 8.0, primary: ['quads', 'glutes'], aliases: ['爬楼', '爬楼梯'] },
  { id: 'stair_machine', label: '登山机', category: 'cardio', places: G, mode: 'time', met: 9.0, primary: ['quads', 'glutes'], aliases: ['楼梯机', '登山机'] },
  { id: 'cycling', label: '骑行', category: 'cardio', places: O, mode: 'distance', met: 7.5, primary: [], aliases: ['骑车', '骑行'] },
  { id: 'spin_bike', label: '动感单车', category: 'cardio', places: GH, mode: 'time', met: 7.0, primary: [], aliases: ['单车', '动感单车'] },
  { id: 'rowing_machine', label: '划船机', category: 'cardio', places: GH, mode: 'time', met: 7.0, primary: ['back'], aliases: ['划船机'] },
  { id: 'elliptical', label: '椭圆机', category: 'cardio', places: G, mode: 'time', met: 5.0, primary: [], aliases: ['椭圆机'] },
  { id: 'jump_rope', label: '跳绳', category: 'cardio', places: ALL, mode: 'time', met: 11.0, primary: ['calves'], aliases: ['跳绳'] },
  { id: 'swimming', label: '游泳', category: 'cardio', places: ['gym', 'outdoor'], mode: 'time', met: 7.0, primary: [], aliases: ['游泳'] },
  { id: 'hiking', label: '徒步', category: 'cardio', places: O, mode: 'distance', met: 6.0, primary: [], aliases: ['徒步', '爬山'] },
  { id: 'hiit', label: 'HIIT', category: 'cardio', places: ALL, mode: 'time', met: 8.0, primary: [], aliases: ['HIIT', '间歇'] },
  // Mobility
  { id: 'stretching', label: '拉伸', category: 'mobility', places: ALL, mode: 'time', met: 2.3, primary: [], aliases: ['拉伸'] },
  { id: 'yoga', label: '瑜伽', category: 'mobility', places: ALL, mode: 'time', met: 2.8, primary: [], aliases: ['瑜伽'] },
  // Sport
  { id: 'basketball', label: '篮球', category: 'sport', places: ['gym', 'outdoor'], mode: 'time', met: 6.5, primary: [], aliases: ['篮球'] },
  { id: 'badminton', label: '羽毛球', category: 'sport', places: ['gym', 'outdoor'], mode: 'time', met: 5.5, primary: [], aliases: ['羽毛球'] },
  { id: 'football', label: '足球', category: 'sport', places: O, mode: 'time', met: 7.0, primary: [], aliases: ['足球'] },
];
const byId = new Map(catalogue.map((e) => [e.id, e]));
export const exerciseById = (id: string) => byId.get(id);

/** Catalogue id for a name the person or the model wrote; null when nothing matches. */
export function matchExercise(name: string): ExerciseDef | null {
  const n = name.trim().toLowerCase();
  if (!n) return null;
  const exact = byId.get(n) ?? catalogue.find((e) => e.label.toLowerCase() === n || e.aliases?.some((a) => a.toLowerCase() === n));
  if (exact) return exact;
  // Longest alias contained in the name, so 「哑铃卧推」 matches 哑铃卧推 rather than 卧推.
  let best: ExerciseDef | null = null, len = 0;
  for (const e of catalogue) for (const a of [e.label, ...(e.aliases ?? [])]) if (a.length > len && n.includes(a.toLowerCase())) { best = e; len = a.length; }
  return best;
}

export interface SetInput { reps?: number | null; weightKg?: number | null; seconds?: number | null }
export interface ExerciseInput { exerciseId?: string | null; name?: string | null; sets?: SetInput[]; minutes?: number | null; distanceKm?: number | null; floors?: number | null }
export interface WorkoutInput { place?: Place | null; minutes?: number | null; rpe?: number | null; exercises: ExerciseInput[] }

export interface ExerciseLoad {
  exerciseId: string | null; label: string; category: Category | null; sets: number; reps: number; volumeKg: number | null; volumeComplete: boolean;
  minutes: number; minutesEstimated: boolean; distanceKm: number | null; floors: number | null; met: number; kcal: number; e1rm: number | null; topSet: { reps: number; weightKg: number } | null;
}
export interface SessionLoad {
  minutes: number; minutesEstimated: boolean; kcal: number; volumeKg: number; volumeComplete: boolean; sets: number; reps: number; distanceKm: number; floors: number;
  rpe: number | null; load: number | null; muscleSets: Partial<Record<Muscle, number>>; moderateMin: number; vigorousMin: number; strength: boolean; cardio: boolean; exercises: ExerciseLoad[];
}

const pos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const r1 = (x: number) => Math.round(x * 10) / 10;
/** Effort scales MET from 0.85× (RPE 1) to 1.2× (RPE 10); RPE 6 or unknown is the catalogue value. */
const effort = (rpe: number | null) => (rpe == null ? 1 : (0.85 + ((Math.min(10, Math.max(1, rpe)) - 1) / 9) * 0.35) / (0.85 + (5 / 9) * 0.35));
/** Minutes one set takes, including rest, when the person did not say. */
const SET_MINUTES = 2.5;
/** 3 m a floor; a fit adult climbs about 4 floors a minute at a steady pace. */
const FLOORS_PER_MIN = 4;

/** ACSM metabolic equations, level ground: MET from speed in km/h. */
export function gaitMet(gait: 'run' | 'walk', kmh: number) {
  const mMin = (kmh * 1000) / 60;
  const vo2 = gait === 'run' || kmh > 8 ? 0.2 * mMin + 3.5 : 0.1 * mMin + 3.5;
  return r1(vo2 / 3.5);
}

export function epley(weightKg: number, reps: number) { return reps === 1 ? weightKg : r1(weightKg * (1 + reps / 30)); }

export function sessionLoad(w: WorkoutInput, bodyKg: number): SessionLoad {
  const rpe = pos(w.rpe) ? Math.min(10, w.rpe) : null;
  const exercises: ExerciseLoad[] = [];
  for (const x of w.exercises ?? []) {
    const def = (x.exerciseId && byId.get(x.exerciseId)) || (x.name ? matchExercise(x.name) : null) || null;
    const sets = (x.sets ?? []).filter((s) => pos(s.reps) || pos(s.seconds));
    let reps = 0, volume = 0, complete = true, e1rm: number | null = null, top: { reps: number; weightKg: number } | null = null;
    for (const s of sets) {
      if (!pos(s.reps)) continue;
      reps += s.reps;
      const external = pos(s.weightKg) ? s.weightKg : 0;
      const body = (def?.bodyShare ?? 0) * bodyKg;
      if (external + body > 0) volume += s.reps * (external + body);
      else if (def?.mode === 'weight' || !def) complete = false;
      if (pos(s.weightKg) && s.reps <= 12) {
        const est = epley(s.weightKg, s.reps);
        if (e1rm === null || est > e1rm) { e1rm = est; top = { reps: s.reps, weightKg: s.weightKg }; }
      }
    }
    const distance = pos(x.distanceKm) ? x.distanceKm : null;
    const floors = pos(x.floors) ? x.floors : null;
    let minutes = pos(x.minutes) ? x.minutes : 0, estimated = false;
    if (!minutes) {
      const held = sets.reduce((s, v) => s + (pos(v.seconds) ? v.seconds : 0), 0);
      if (floors) { minutes = floors / FLOORS_PER_MIN; estimated = true; }
      else if (sets.length) { minutes = sets.length * SET_MINUTES + held / 60; estimated = true; }
    }
    let met = def?.met ?? 4;
    if (def?.gait && distance && pos(x.minutes)) met = gaitMet(def.gait, distance / (x.minutes / 60));
    met = r1(met * effort(rpe));
    const kcal = Math.max(0, Math.round((met - 1) * bodyKg * (minutes / 60)));
    exercises.push({ exerciseId: def?.id ?? null, label: def?.label ?? String(x.name ?? '其他'), category: def?.category ?? null, sets: sets.length, reps,
      volumeKg: reps ? Math.round(volume) : null, volumeComplete: complete, minutes: r1(minutes), minutesEstimated: estimated, distanceKm: distance, floors, met, kcal, e1rm, topSet: top });
  }
  const sumMin = exercises.reduce((s, e) => s + e.minutes, 0);
  const minutes = pos(w.minutes) ? w.minutes : r1(sumMin);
  // A stated session length rescales the per-exercise energy, so warm-up and rest between exercises are counted once.
  const scale = pos(w.minutes) && sumMin > 0 ? w.minutes / sumMin : 1;
  for (const e of exercises) e.kcal = Math.round(e.kcal * scale);
  const muscleSets: Partial<Record<Muscle, number>> = {};
  for (const e of exercises) {
    const def = e.exerciseId ? byId.get(e.exerciseId) : null;
    if (!def || !e.sets || def.category === 'cardio' || def.category === 'mobility') continue;
    for (const m of def.primary) muscleSets[m] = (muscleSets[m] ?? 0) + e.sets;
    for (const m of def.secondary ?? []) muscleSets[m] = (muscleSets[m] ?? 0) + e.sets * 0.5;
  }
  // WHO intensity bands: 3–6 MET moderate, ≥ 6 vigorous.
  let moderate = 0, vigorous = 0;
  for (const e of exercises) { const m = e.minutes * scale; if (e.met >= 6) vigorous += m; else if (e.met >= 3) moderate += m; }
  return {
    minutes, minutesEstimated: !pos(w.minutes) && exercises.some((e) => e.minutesEstimated), kcal: exercises.reduce((s, e) => s + e.kcal, 0),
    volumeKg: exercises.reduce((s, e) => s + (e.volumeKg ?? 0), 0), volumeComplete: exercises.every((e) => e.volumeComplete),
    sets: exercises.reduce((s, e) => s + e.sets, 0), reps: exercises.reduce((s, e) => s + e.reps, 0),
    distanceKm: r1(exercises.reduce((s, e) => s + (e.distanceKm ?? 0), 0)), floors: exercises.reduce((s, e) => s + (e.floors ?? 0), 0),
    rpe, load: rpe !== null && minutes > 0 ? Math.round(rpe * minutes) : null, muscleSets: Object.fromEntries(Object.entries(muscleSets).map(([k, v]) => [k, r1(v!)])),
    moderateMin: Math.round(moderate), vigorousMin: Math.round(vigorous),
    strength: exercises.some((e) => e.category === 'strength' || e.category === 'bodyweight'), cardio: exercises.some((e) => e.category === 'cardio' || e.category === 'sport'), exercises,
  };
}

/**
 * Older and imported workouts have only an activity, minutes and a 1–5 intensity. Their session load uses the
 * intensity mapped onto CR-10 (1→2, 3→5, 5→8), which is stated as an estimate.
 */
const legacyRpe = (intensity: unknown) => (pos(intensity) ? Math.round(2 + (Math.min(5, intensity) - 1) * 1.5) : null);
const legacyCategory: Record<string, Category> = { strength: 'strength', yoga: 'mobility', stretching: 'mobility', pilates: 'mobility', basketball: 'sport', football: 'sport', badminton: 'sport', tennis: 'sport', table_tennis: 'sport' };

export interface SessionRecord { id: string; date: string; title: string; place: Place | null; source: string | null; rpeEstimated: boolean; load: SessionLoad }

/** A stored workout entry (journal kind 'workout') with its load. Structured entries carry `exercises`. */
export function sessionFromEntry(e: { id: string; date: string; title: string; data: any }, bodyKg: number): SessionRecord {
  const d = e.data ?? {};
  const place = ['gym', 'home', 'outdoor'].includes(d.place) ? d.place as Place : null;
  if (Array.isArray(d.exercises) && d.exercises.length) {
    return { id: e.id, date: e.date, title: e.title, place, source: d.source ?? null, rpeEstimated: false, load: sessionLoad({ place, minutes: d.minutes, rpe: d.rpe, exercises: d.exercises }, bodyKg) };
  }
  const rpe = pos(d.rpe) ? d.rpe : legacyRpe(d.intensity);
  const id = typeof d.activity === 'string' ? d.activity : 'other';
  const def = byId.get(id) ?? byId.get(({ brisk_walking: 'walking', rowing: 'rowing_machine', jump_rope: 'jump_rope', strength: '' } as Record<string, string>)[id] ?? '');
  const load = sessionLoad({ minutes: d.minutes, rpe, exercises: [{ exerciseId: def?.id ?? null, name: def ? null : (e.title || id), minutes: d.minutes, distanceKm: d.distanceKm }] }, bodyKg);
  if (!def) {
    const cat = legacyCategory[id] ?? (id === 'other' ? null : 'cardio');
    for (const x of load.exercises) x.category = cat;
    load.strength = cat === 'strength'; load.cardio = cat === 'cardio' || cat === 'sport';
  }
  // A stored energy figure (a watch, or the earlier estimate) is kept: it was measured or shown to the person.
  if (pos(d.kcal)) load.kcal = Math.round(d.kcal);
  return { id: e.id, date: e.date, title: e.title, place, source: d.source ?? null, rpeEstimated: !pos(d.rpe) && rpe !== null, load };
}

const dayIndex = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
const dayOf = (index: number) => new Date(index * 86_400_000).toISOString().slice(0, 10);

export interface WeekSummary { from: string; to: string; sessions: number; strengthSessions: number; cardioSessions: number; minutes: number; kcal: number; volumeKg: number; load: number; activeMin: number }
export interface TrainingSummary {
  to: string; historyDays: number;
  week: WeekSummary & { muscleSets: Partial<Record<Muscle, number>>; unknownLoadSessions: number };
  weeks: WeekSummary[];
  acwr: { acute: number; chronic: number | null; ratio: number | null; zone: 'low' | 'steady' | 'rising' | 'spike' | 'insufficient' };
  monotony: { value: number | null; strain: number | null; high: boolean };
  lifts: { exerciseId: string; label: string; best: number; previous: number | null; change: number | null; top: { reps: number; weightKg: number } }[];
  lastTrained: Partial<Record<Muscle, string>>;
  daily: { date: string; load: number; minutes: number }[];
}

/** `to` is the last day included (normally today). Sessions may span any range; only the last 56 days are read. */
export function trainingSummary(sessions: SessionRecord[], to: string): TrainingSummary {
  const end = dayIndex(to);
  const within = (s: SessionRecord, from: number, upto: number) => { const i = dayIndex(s.date); return i >= from && i <= upto; };
  const week = (offset: number): WeekSummary => {
    const upto = end - offset * 7, from = upto - 6;
    const list = sessions.filter((s) => within(s, from, upto));
    return { from: dayOf(from), to: dayOf(upto), sessions: list.length, strengthSessions: list.filter((s) => s.load.strength).length, cardioSessions: list.filter((s) => s.load.cardio).length,
      minutes: Math.round(list.reduce((a, s) => a + s.load.minutes, 0)), kcal: list.reduce((a, s) => a + s.load.kcal, 0), volumeKg: list.reduce((a, s) => a + s.load.volumeKg, 0),
      load: list.reduce((a, s) => a + (s.load.load ?? 0), 0),
      // WHO: a vigorous minute counts as two moderate ones.
      activeMin: list.reduce((a, s) => a + s.load.moderateMin + 2 * s.load.vigorousMin, 0) };
  };
  const weeks = Array.from({ length: 8 }, (_, i) => week(7 - i));
  const current = weeks[7];
  const recent = sessions.filter((s) => within(s, end - 6, end));
  const muscleSets: Partial<Record<Muscle, number>> = {};
  for (const s of recent) for (const [m, v] of Object.entries(s.load.muscleSets)) muscleSets[m as Muscle] = r1((muscleSets[m as Muscle] ?? 0) + v!);
  const first = sessions.length ? Math.min(...sessions.map((s) => dayIndex(s.date))) : null;
  const historyDays = first === null ? 0 : end - first + 1;
  const acute = current.load;
  const chronicWeeks = weeks.slice(4);
  const chronic = historyDays >= 28 ? Math.round(chronicWeeks.reduce((a, w) => a + w.load, 0) / 4) : null;
  const ratio = chronic && chronic > 0 ? Math.round((acute / chronic) * 100) / 100 : null;
  const zone = ratio === null ? 'insufficient' : ratio < 0.8 ? 'low' : ratio <= 1.3 ? 'steady' : ratio <= 1.5 ? 'rising' : 'spike';
  const daily = Array.from({ length: 7 }, (_, i) => {
    const d = end - 6 + i;
    const list = sessions.filter((s) => dayIndex(s.date) === d);
    return { date: dayOf(d), load: list.reduce((a, s) => a + (s.load.load ?? 0), 0), minutes: Math.round(list.reduce((a, s) => a + s.load.minutes, 0)) };
  });
  const loads = daily.map((d) => d.load);
  const mean = loads.reduce((a, b) => a + b, 0) / 7;
  const sd = Math.sqrt(loads.reduce((a, b) => a + (b - mean) ** 2, 0) / 7);
  const monotonyValue = mean > 0 && sd > 0 ? Math.round((mean / sd) * 100) / 100 : null;
  const lifts = new Map<string, { label: string; best: number; previous: number | null; top: { reps: number; weightKg: number } }>();
  for (const s of sessions) {
    const i = dayIndex(s.date);
    const recentHalf = i > end - 28 && i <= end, earlier = i > end - 56 && i <= end - 28;
    for (const x of s.load.exercises) {
      if (!x.exerciseId || x.e1rm === null || (!recentHalf && !earlier)) continue;
      const cur = lifts.get(x.exerciseId) ?? { label: x.label, best: 0, previous: null, top: x.topSet! };
      if (recentHalf && x.e1rm > cur.best) { cur.best = x.e1rm; cur.top = x.topSet!; }
      if (earlier && (cur.previous === null || x.e1rm > cur.previous)) cur.previous = x.e1rm;
      lifts.set(x.exerciseId, cur);
    }
  }
  const lastTrained: Partial<Record<Muscle, string>> = {};
  for (const s of [...sessions].sort((a, b) => a.date.localeCompare(b.date))) for (const m of Object.keys(s.load.muscleSets) as Muscle[]) if (dayIndex(s.date) <= end) lastTrained[m] = s.date;
  return {
    to, historyDays,
    week: { ...current, muscleSets, unknownLoadSessions: recent.filter((s) => s.load.load === null).length },
    weeks, acwr: { acute, chronic, ratio, zone },
    monotony: { value: monotonyValue, strain: monotonyValue !== null ? Math.round(acute * monotonyValue) : null, high: monotonyValue !== null && monotonyValue > 2 },
    lifts: [...lifts].filter(([, v]) => v.best > 0).map(([id, v]) => ({ exerciseId: id, label: v.label, best: v.best, previous: v.previous, change: v.previous ? r1(v.best - v.previous) : null, top: v.top })).sort((a, b) => b.best - a.best).slice(0, 8),
    lastTrained, daily,
  };
}

// ——— Goals ———

export type GoalKind = 'lean_muscle' | 'fat_loss' | 'strength' | 'endurance' | 'general';
export const goalKinds: Record<GoalKind, { label: string; tagline: string; proteinPerKg: number; strengthPerWeek: number; setsPerMuscle: number | null; activeMinWeek: number; cardioPerWeek: number }> = {
  // Hypertrophy: ≥ 10 hard sets per muscle a week (Schoenfeld et al. 2017), protein ≈ 1.6 g/kg (Morton et al. 2018).
  lean_muscle: { label: '薄肌', tagline: '低体脂、有线条：力量训练为主，体重基本不动，蛋白质吃够', proteinPerKg: 1.6, strengthPerWeek: 3, setsPerMuscle: 10, activeMinWeek: 150, cardioPerWeek: 1 },
  fat_loss: { label: '减脂', tagline: '每周掉 0.5%–1% 体重，同时保住肌肉', proteinPerKg: 1.8, strengthPerWeek: 2, setsPerMuscle: 6, activeMinWeek: 225, cardioPerWeek: 2 },
  strength: { label: '增力', tagline: '主项重量稳步上涨', proteinPerKg: 1.6, strengthPerWeek: 3, setsPerMuscle: 6, activeMinWeek: 150, cardioPerWeek: 0 },
  endurance: { label: '耐力', tagline: '跑得更远、心肺更好', proteinPerKg: 1.4, strengthPerWeek: 1, setsPerMuscle: null, activeMinWeek: 300, cardioPerWeek: 3 },
  // WHO 2020: 150–300 moderate minutes a week and muscle strengthening on 2 days.
  general: { label: '保持健康', tagline: '世卫组织的底线：每周 150 分钟中等强度活动，两天力量训练', proteinPerKg: 1.2, strengthPerWeek: 2, setsPerMuscle: null, activeMinWeek: 150, cardioPerWeek: 0 },
};
export const majorMuscles: Muscle[] = ['chest', 'back', 'shoulders', 'quads', 'hamstrings', 'glutes'];

export type CheckState = 'met' | 'partial' | 'missed' | 'unknown' | 'warning';
export interface Check { key: string; area: '训练' | '营养' | '睡眠' | '恢复' | '体重'; label: string; state: CheckState; value: string; target: string; advice: string }

export interface ReviewInput {
  kind: GoalKind; weightKg: number | null; summary: TrainingSummary;
  protein: { average: number | null; days: number };
  sleep: { average: number | null; nights: number; debtHours: number | null; target: number | null };
  kcal: { average: number | null; days: number; tdee: number | null };
  weight: { state: string; perWeek: number | null };
  strain: boolean;
}

/** The goal's requirements checked against the last 7 days. Every value here is computed; the model only explains it. */
export function goalReview(r: ReviewInput): { checks: Check[]; met: number; known: number; score: number | null } {
  const g = goalKinds[r.kind];
  const w = r.summary.week;
  const checks: Check[] = [];
  const ratio = (v: number, t: number) => (v >= t ? 'met' : v >= t * 0.6 ? 'partial' : 'missed') as CheckState;
  if (g.strengthPerWeek > 0) checks.push({ key: 'strength', area: '训练', label: '力量训练次数', state: ratio(w.strengthSessions, g.strengthPerWeek), value: `${w.strengthSessions} 次`, target: `每周 ≥ ${g.strengthPerWeek} 次`, advice: w.strengthSessions >= g.strengthPerWeek ? '保持现在的频率' : `本周还差 ${g.strengthPerWeek - w.strengthSessions} 次力量训练` });
  if (g.setsPerMuscle) {
    const short = majorMuscles.filter((m) => (w.muscleSets[m] ?? 0) < g.setsPerMuscle!);
    const covered = majorMuscles.length - short.length;
    checks.push({ key: 'sets', area: '训练', label: '主要肌群每周组数', state: w.sessions === 0 ? 'missed' : covered === majorMuscles.length ? 'met' : covered >= 3 ? 'partial' : 'missed',
      value: majorMuscles.map((m) => `${muscleLabel[m]} ${w.muscleSets[m] ?? 0}`).join('、'), target: `每个肌群 ≥ ${g.setsPerMuscle} 组`, advice: short.length ? `补练：${short.map((m) => muscleLabel[m]).join('、')}` : '各主要肌群都练够了' });
  }
  checks.push({ key: 'active', area: '训练', label: '中高强度活动', state: ratio(w.activeMin, g.activeMinWeek), value: `${w.activeMin} 分钟（高强度按 2 倍计）`, target: `每周 ≥ ${g.activeMinWeek} 分钟`, advice: w.activeMin >= g.activeMinWeek ? '活动量够了' : `还差约 ${g.activeMinWeek - w.activeMin} 分钟，快走、爬楼都算` });
  if (g.cardioPerWeek > 0) checks.push({ key: 'cardio', area: '训练', label: '有氧次数', state: ratio(w.cardioSessions, g.cardioPerWeek), value: `${w.cardioSessions} 次`, target: `每周 ≥ ${g.cardioPerWeek} 次`, advice: w.cardioSessions >= g.cardioPerWeek ? '有氧够了' : '加一次 30 分钟慢跑、骑行或爬楼' });
  const a = r.summary.acwr;
  if (a.zone !== 'insufficient') checks.push({ key: 'acwr', area: '恢复', label: '负荷变化（本周 / 近 4 周平均）', state: a.zone === 'steady' ? 'met' : a.zone === 'low' ? 'partial' : 'warning', value: String(a.ratio), target: '0.8–1.3',
    advice: a.zone === 'spike' ? '本周负荷比平时高出一半以上，下周先减量' : a.zone === 'rising' ? '负荷涨得偏快，别再加了' : a.zone === 'low' ? '本周练得比平时少' : '负荷在平稳变化' });
  if (r.summary.monotony.high) checks.push({ key: 'monotony', area: '恢复', label: '训练单调度', state: 'warning', value: String(r.summary.monotony.value), target: '≤ 2', advice: '每天强度差不多，安排轻重交替和完整休息日' });
  if (r.strain) checks.push({ key: 'strain', area: '恢复', label: '身体信号', state: 'warning', value: '静息心率升高、心率变异性下降', target: '在本人基线内', advice: '今天以恢复为主，不做高强度' });
  const proteinTarget = r.weightKg ? Math.round(r.weightKg * g.proteinPerKg) : null;
  checks.push(r.protein.days < 3 || r.protein.average === null || proteinTarget === null
    ? { key: 'protein', area: '营养', label: '蛋白质', state: 'unknown', value: `${r.protein.days} 天有记录`, target: proteinTarget ? `每天 ≥ ${proteinTarget} 克（${g.proteinPerKg} 克/公斤）` : '需要体重', advice: proteinTarget ? '记录至少 3 天饮食才能判断' : '先在健康档案里填体重' }
    : { key: 'protein', area: '营养', label: '蛋白质', state: ratio(r.protein.average, proteinTarget), value: `平均 ${r.protein.average} 克/天（${r.protein.days} 天）`, target: `每天 ≥ ${proteinTarget} 克（${g.proteinPerKg} 克/公斤）`, advice: r.protein.average >= proteinTarget ? '蛋白质够了' : `每天还差 ${proteinTarget - r.protein.average} 克，约 ${Math.max(1, Math.round((proteinTarget - r.protein.average) / 25))} 份掌心大小的肉、蛋或豆制品` });
  if (r.kcal.days >= 3 && r.kcal.average !== null && r.kcal.tdee) {
    const diff = r.kcal.average - r.kcal.tdee;
    const want = r.kind === 'fat_loss' ? [-750, -250] : r.kind === 'lean_muscle' ? [-300, 200] : r.kind === 'strength' ? [-100, 400] : [-300, 300];
    checks.push({ key: 'energy', area: '营养', label: '热量收支', state: diff >= want[0] && diff <= want[1] ? 'met' : 'partial', value: `平均摄入 ${r.kcal.average} kcal，比估算消耗${diff >= 0 ? '多' : '少'} ${Math.abs(diff)}`, target: `比估算消耗 ${want[0]} 到 +${want[1]} kcal`,
      advice: diff < want[0] ? '吃得太少，肌肉会跟着掉' : diff > want[1] ? '吃得偏多' : '热量合适（估算值，以体重趋势为准）' });
  }
  if (r.sleep.nights < 5) checks.push({ key: 'sleep', area: '睡眠', label: '睡眠', state: 'unknown', value: `${r.sleep.nights} 晚有记录`, target: `每晚 ${r.sleep.target ?? 7.5} 小时`, advice: '记录至少 5 晚睡眠才能判断' });
  else checks.push({ key: 'sleep', area: '睡眠', label: '睡眠', state: (r.sleep.debtHours ?? 0) < 1 ? 'met' : (r.sleep.debtHours ?? 0) < 5 ? 'partial' : 'missed', value: `平均 ${r.sleep.average} 小时${r.sleep.debtHours ? `，欠 ${r.sleep.debtHours} 小时` : ''}`, target: `每晚 ${r.sleep.target ?? 7.5} 小时`, advice: (r.sleep.debtHours ?? 0) >= 1 ? '睡不够时肌肉长得慢、食欲更难控制，先补睡眠' : '睡眠够了' });
  if (r.weight.state !== 'insufficient' && r.weightKg) {
    const pct = r.weight.perWeek !== null ? (r.weight.perWeek / r.weightKg) * 100 : 0;
    const ok = r.kind === 'fat_loss' ? pct <= -0.25 && pct >= -1.2 : r.kind === 'lean_muscle' ? pct >= -0.75 && pct <= 0.35 : r.kind === 'strength' ? pct >= -0.3 && pct <= 0.6 : Math.abs(pct) <= 0.5;
    checks.push({ key: 'weight', area: '体重', label: '体重趋势', state: ok ? 'met' : 'partial', value: r.weight.state === 'steady' ? '基本持平' : `每周${(r.weight.perWeek ?? 0) > 0 ? '+' : ''}${r.weight.perWeek} 公斤（${Math.round(pct * 100) / 100}%）`,
      target: r.kind === 'fat_loss' ? '每周 −0.25% 到 −1%' : r.kind === 'lean_muscle' ? '基本持平或缓慢变化' : '基本持平', advice: ok ? '体重在合适的方向上' : r.kind === 'fat_loss' ? '体重下降速度不在范围内，调整热量' : '体重变化偏快，看看热量' });
  } else checks.push({ key: 'weight', area: '体重', label: '体重趋势', state: 'unknown', value: '测量不足', target: '两周内量 6 次', advice: '每周固定早上空腹称几次体重' });
  const known = checks.filter((c) => c.state !== 'unknown');
  const pts = known.reduce((s, c) => s + (c.state === 'met' ? 1 : c.state === 'partial' ? 0.5 : 0), 0);
  return { checks, met: known.filter((c) => c.state === 'met').length, known: known.length, score: known.length ? Math.round((pts / known.length) * 100) : null };
}

const zoneText = { low: '比平时少', steady: '平稳', rising: '偏快上升', spike: '骤增', insufficient: '历史不足 28 天，无法比较' };
/** Plain text for the chat agent and the AI prompts: every number here was computed by code. */
export function trainingText(s: TrainingSummary, recent: SessionRecord[]): string {
  const w = s.week;
  const sets = Object.entries(w.muscleSets).map(([m, v]) => `${muscleLabel[m as Muscle]} ${v}`).join('、') || '无';
  const lines = [
    `最近 7 天（${w.from} 至 ${w.to}）：训练 ${w.sessions} 次（力量 ${w.strengthSessions}、有氧 ${w.cardioSessions}），共 ${w.minutes} 分钟，中高强度活动 ${w.activeMin} 分钟（高强度按 2 倍计），运动消耗约 ${w.kcal} kcal，力量总容量 ${w.volumeKg} kg，训练负荷 ${w.load}（RPE×分钟）${w.unknownLoadSessions ? `，${w.unknownLoadSessions} 次缺 RPE 未计入负荷` : ''}`,
    `每个肌群本周有效组数：${sets}`,
    `负荷变化：本周 ${s.acwr.acute}，近 4 周平均每周 ${s.acwr.chronic ?? '—'}，比值 ${s.acwr.ratio ?? '—'}（${zoneText[s.acwr.zone]}）`,
    s.monotony.value !== null ? `单调度 ${s.monotony.value}${s.monotony.high ? '（偏高：每天强度太像）' : ''}` : '',
    s.lifts.length ? `主要动作估算 1RM（近 4 周最好 / 之前 4 周）：${s.lifts.map((l) => `${l.label} ${l.best}kg${l.previous ? ` / ${l.previous}kg` : ''}`).join('、')}` : '',
    `前 8 周每周负荷：${s.weeks.map((x) => x.load).join(' → ')}`,
    recent.length ? `最近的训练：\n${recent.slice(0, 8).map((r) => `- ${r.date} ${r.title || '训练'}${r.place ? `（${placeLabel[r.place]}）` : ''}：${r.load.minutes} 分钟${r.load.rpe ? ` RPE ${r.load.rpe}${r.rpeEstimated ? '（由强度估算）' : ''}` : ''}，${r.load.exercises.map((x) => `${x.label}${x.sets ? ` ${x.sets}组${x.reps ? `/${x.reps}次` : ''}` : ''}${x.topSet ? ` 最重 ${x.topSet.weightKg}kg×${x.topSet.reps}` : ''}${x.distanceKm ? ` ${x.distanceKm}km` : ''}${x.floors ? ` ${x.floors}层` : ''}`).join('，')}，约 ${r.load.kcal} kcal`).join('\n')}` : '还没有训练记录',
  ];
  return `训练负荷（由代码计算，数字以此为准）：\n${lines.filter(Boolean).join('\n')}`;
}
