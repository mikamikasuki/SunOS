/** Health profile, targets, activity energy and scoring — all computed locally, no AI. */

export interface HealthProfile {
  sex?: 'male' | 'female';
  birthYear?: number;
  heightCm?: number;
  weightKg?: number;
  activityLevel?: 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';
  goal?: 'lose' | 'maintain' | 'gain';
  targetWeightKg?: number;
  conditions?: string;
  diet?: string;
  overrides?: Partial<Targets>;
  goals?: HealthGoal[];
}

export interface HealthGoal {
  id: string; title: string; type: 'body' | 'fitness' | 'nutrition' | 'sleep' | 'habit';
  metric?: 'weight_kg' | 'body_fat_pct' | 'steps' | 'sleep_hours' | 'exercise_min_week' | 'resting_hr';
  target?: number | null; start?: number | null; deadline?: string; plan?: string; createdAt: string; done?: boolean;
}

export interface Targets {
  kcal: number | null; proteinG: number | null; carbsG: number | null; fatG: number | null; fiberG: number | null;
  steps: number | null; exerciseMinWeek: number | null; sleepHours: number | null; waterMl: number | null; activeKcal: number | null;
}

const activityFactor = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very_active: 1.9 };

export function bmr(p: HealthProfile): number | null {
  // Historical profiles can predate the current editing schema. Never treat an
  // unknown sex as female or use invalid measurements in the formula.
  if ((p.sex !== 'male' && p.sex !== 'female') || !Number.isFinite(p.weightKg) || !Number.isFinite(p.heightCm) || !Number.isFinite(p.birthYear)
    || p.weightKg! <= 0 || p.heightCm! <= 0 || !Number.isInteger(p.birthYear) || p.birthYear! < 1900 || p.birthYear! > new Date().getFullYear()) return null;
  const age = new Date().getFullYear() - p.birthYear!;
  // Mifflin–St Jeor
  const value = Math.round(10 * p.weightKg! + 6.25 * p.heightCm! - 5 * age + (p.sex === 'male' ? 5 : -161));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function targets(p: HealthProfile): Targets & { bmr: number | null; tdee: number | null; bmi: number | null } {
  const base = bmr(p);
  // A restored legacy field may be an arbitrary JSON value, including an
  // object that cannot be converted to a property key.
  const factor = p.activityLevel == null ? activityFactor.light
    : typeof p.activityLevel === 'string' && Object.hasOwn(activityFactor, p.activityLevel) ? activityFactor[p.activityLevel] : NaN;
  const rawTdee = base !== null && Number.isFinite(factor) ? Math.round(base * factor) : null;
  const tdee = rawTdee !== null && Number.isFinite(rawTdee) ? rawTdee : null;
  const known = (v: number) => Number.isFinite(v) && v >= 0 ? v : null;
  const goalKnown = p.goal == null || ['lose', 'maintain', 'gain'].includes(p.goal);
  const invalidInput = (p.sex != null && p.sex !== 'male' && p.sex !== 'female')
    || (p.weightKg != null && (!Number.isFinite(p.weightKg) || p.weightKg <= 0))
    || (p.heightCm != null && (!Number.isFinite(p.heightCm) || p.heightCm <= 0))
    || (p.birthYear != null && (!Number.isInteger(p.birthYear) || p.birthYear < 1900 || p.birthYear > new Date().getFullYear()))
    || !Number.isFinite(factor) || (base !== null && tdee === null)
    || (p.sex != null && p.weightKg != null && p.heightCm != null && p.birthYear != null && base === null);
  const kcal = goalKnown && !invalidInput ? known(tdee !== null ? Math.round(tdee + (p.goal === 'lose' ? -500 : p.goal === 'gain' ? 300 : 0)) : 2000) : null;
  const weight = p.weightKg == null ? 65 : Number.isFinite(p.weightKg) && p.weightKg > 0 ? p.weightKg : null;
  const proteinG = weight !== null && goalKnown ? known(Math.round(weight * (p.goal === 'lose' || p.goal === 'gain' ? 1.8 : 1.4))) : null;
  const fatG = kcal !== null ? known(Math.round((kcal * 0.27) / 9)) : null;
  const carbsG = kcal !== null && proteinG !== null && fatG !== null ? known(Math.max(50, Math.round((kcal - proteinG * 4 - fatG * 9) / 4))) : null;
  const computed: Targets = {
    kcal, proteinG, carbsG, fatG, fiberG: kcal !== null ? known(Math.round((kcal / 1000) * 14)) : null,
    steps: p.activityLevel == null || Number.isFinite(factor) ? (p.activityLevel === 'sedentary' ? 6000 : 8000) : null, exerciseMinWeek: 150, sleepHours: 7.5,
    waterMl: weight !== null ? known(Math.round(weight * 33 / 100) * 100) : null, activeKcal: goalKnown ? (p.goal === 'lose' ? 450 : 350) : null,
  };
  const rawBmi = Number.isFinite(p.weightKg) && p.weightKg! > 0 && Number.isFinite(p.heightCm) && p.heightCm! > 0
    ? p.weightKg! / (p.heightCm! / 100) ** 2 : NaN;
  const roundedBmi = Math.round(rawBmi * 10) / 10;
  const bmi = Number.isFinite(roundedBmi) && roundedBmi > 0 ? roundedBmi : null;
  const overrides: unknown = p.overrides;
  const invalidOverrides = overrides !== undefined && (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides));
  for (const key of Object.keys(computed) as (keyof Targets)[]) {
    if (invalidOverrides) {
      // A malformed historical map cannot tell us which targets were set.
      computed[key] = null;
    } else if (overrides && Object.hasOwn(overrides, key)) {
      const value = (overrides as Record<string, unknown>)[key];
      computed[key] = typeof value === 'number' ? known(value) : null;
    }
  }
  return { ...computed, bmr: base, tdee, bmi };
}

/** Compendium-of-Physical-Activities style MET values; intensity 1-5 scales around the base. */
export const activities: Record<string, { label: string; met: number }> = {
  walking: { label: '步行', met: 3.5 }, brisk_walking: { label: '快走', met: 4.8 }, running: { label: '跑步', met: 9.0 },
  cycling: { label: '骑行', met: 7.5 }, swimming: { label: '游泳', met: 7.0 }, strength: { label: '力量训练', met: 5.0 },
  hiit: { label: 'HIIT', met: 8.0 }, yoga: { label: '瑜伽', met: 2.8 }, pilates: { label: '普拉提', met: 3.5 },
  hiking: { label: '徒步', met: 6.0 }, basketball: { label: '篮球', met: 6.5 }, football: { label: '足球', met: 7.0 },
  badminton: { label: '羽毛球', met: 5.5 }, tennis: { label: '网球', met: 7.0 }, table_tennis: { label: '乒乓球', met: 4.0 },
  rowing: { label: '划船机', met: 7.0 }, elliptical: { label: '椭圆机', met: 5.0 }, jump_rope: { label: '跳绳', met: 11.0 },
  dance: { label: '跳舞', met: 5.0 }, stretching: { label: '拉伸', met: 2.3 }, other: { label: '其他', met: 4.0 },
};

export function workoutKcal(activity: string, minutes: number, intensity: number, weightKg: number) {
  const met = (activities[activity]?.met ?? 4) * (0.7 + 0.15 * Math.min(5, Math.max(1, intensity || 3)));
  // Net energy above rest: (MET - 1) × kg × hours.
  return Math.round((met - 1) * weightKg * (minutes / 60));
}

export interface DayAggregate {
  date: string; kcalIn: number | null; proteinG: number | null; carbsG: number | null; fatG: number | null; meals: number;
  missingMealFields?: Record<'kcal' | 'proteinG' | 'carbsG' | 'fatG', number>; missingWorkoutMinutes?: number; missingSleepHours?: number;
  steps: number | null; activeKcal: number | null; exerciseMin: number | null; exerciseRecorded?: boolean; sleepHours: number | null;
  restingHr: number | null; hrv: number | null; weightKg: number | null; bodyFatPct: number | null; waterMl: number | null; invalidWaterRecords?: number; mood: number | null;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** 0-100 daily score from the four pillars, ignoring pillars without data. */
export function dayScore(d: DayAggregate, t: Targets) {
  const parts: { key: string; label: string; value: number; coverage?: number; missing?: string[] }[] = [];
  if (d.meals && d.kcalIn !== null && d.proteinG !== null && !d.missingMealFields?.kcal && !d.missingMealFields?.proteinG && t.kcal !== null && t.proteinG !== null && t.kcal > 0 && t.proteinG > 0) {
    const ratio = d.kcalIn / t.kcal;
    parts.push({ key: 'nutrition', label: '饮食', value: clamp(1 - Math.abs(1 - ratio) * 1.5) * 0.6 + clamp(d.proteinG / t.proteinG) * 0.4 });
  }
  const exerciseRecorded = t.exerciseMinWeek !== null && t.exerciseMinWeek > 0 && !d.missingWorkoutMinutes && (d.exerciseMin !== null && (d.exerciseRecorded ?? d.exerciseMin > 0));
  const stepsRecorded = d.steps !== null && t.steps !== null && t.steps > 0;
  if (stepsRecorded || exerciseRecorded) parts.push({ key: 'activity', label: '活动', value: (stepsRecorded ? clamp(d.steps! / t.steps!) * 0.6 : 0) + (exerciseRecorded ? clamp((d.exerciseMin! / t.exerciseMinWeek!) * 5) * 0.4 : 0),
    coverage: (stepsRecorded ? 60 : 0) + (exerciseRecorded ? 40 : 0), missing: [...(!stepsRecorded ? ['步数或目标'] : []), ...(!exerciseRecorded ? ['锻炼时长'] : [])] });
  if (d.sleepHours !== null && !d.missingSleepHours && t.sleepHours !== null && Number.isFinite(t.sleepHours) && t.sleepHours > 0) parts.push({ key: 'sleep', label: '睡眠', value: clamp(1 - Math.abs(t.sleepHours - d.sleepHours) / 3) });
  if (d.restingHr !== null || d.hrv !== null) parts.push({ key: 'recovery', label: '恢复', value: d.hrv !== null ? clamp((d.hrv - 15) / 60) : clamp((80 - (d.restingHr ?? 70)) / 30) });
  const total = parts.length ? Math.round((parts.reduce((s, p) => s + p.value, 0) / parts.length) * 100) : null;
  return { total, parts: parts.map((p) => ({ ...p, value: Math.round(p.value * 100) })) };
}

export const metricInfo: Record<string, { label: string; unit: string; agg: 'sum' | 'avg' | 'last' | 'min' }> = {
  steps: { label: '步数', unit: '步', agg: 'sum' },
  active_kcal: { label: '活动消耗', unit: 'kcal', agg: 'sum' },
  exercise_min: { label: '锻炼时长', unit: '分钟', agg: 'sum' },
  distance_km: { label: '步行跑步距离', unit: 'km', agg: 'sum' },
  resting_hr: { label: '静息心率', unit: 'bpm', agg: 'avg' },
  heart_rate: { label: '平均心率', unit: 'bpm', agg: 'avg' },
  hrv: { label: '心率变异性', unit: 'ms', agg: 'avg' },
  weight_kg: { label: '体重', unit: 'kg', agg: 'last' },
  body_fat_pct: { label: '体脂率', unit: '%', agg: 'last' },
  sleep_hours: { label: '睡眠', unit: '小时', agg: 'sum' },
  spo2: { label: '血氧', unit: '%', agg: 'avg' },
  bp_sys: { label: '收缩压', unit: 'mmHg', agg: 'avg' },
  bp_dia: { label: '舒张压', unit: 'mmHg', agg: 'avg' },
  water_ml: { label: '饮水', unit: 'ml', agg: 'sum' },
  vo2max: { label: '最大摄氧量', unit: 'ml/kg/min', agg: 'last' },
};
