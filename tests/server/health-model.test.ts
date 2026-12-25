import { describe, expect, it } from 'vitest';
import { bmr, dayScore, targets, workoutKcal, type DayAggregate, type Targets } from '../../apps/server/src/health/model.js';

const emptyDay = (over: Partial<DayAggregate> = {}): DayAggregate => ({
  date: '2026-10-20', kcalIn: 0, proteinG: 0, carbsG: 0, fatG: 0, meals: 0, steps: null, activeKcal: null, exerciseMin: 0,
  sleepHours: null, restingHr: null, hrv: null, weightKg: null, waterMl: null, mood: null, ...over,
});

const profile = { sex: 'male' as const, birthYear: 1990, heightCm: 175, weightKg: 70, activityLevel: 'moderate' as const, goal: 'lose' as const };

describe('health model: BMR and targets', () => {
  it('uses Mifflin-St Jeor for a known male profile', () => {
    const age = new Date().getFullYear() - 1990;
    const expected = Math.round(10 * 70 + 6.25 * 175 - 5 * age + 5);
    expect(bmr(profile)).toBe(expected);
  });

  it('female constant is -161 instead of +5', () => {
    const age = new Date().getFullYear() - 1990;
    const expected = Math.round(10 * 70 + 6.25 * 175 - 5 * age - 161);
    expect(bmr({ ...profile, sex: 'female' })).toBe(expected);
  });

  it('kcal is TDEE minus 500 for weight loss, and macros are consistent', () => {
    const base = bmr(profile)!;
    const t = targets(profile);
    expect(t.bmr).toBe(base);
    expect(t.tdee).toBe(Math.round(base * 1.55));
    expect(t.kcal).toBe(t.tdee! - 500);
    expect(t.proteinG).toBe(Math.round(70 * 1.8));
    expect(t.carbsG).toBeGreaterThanOrEqual(0);
    expect(t.carbsG).toBeGreaterThanOrEqual(50);
    expect(t.fatG).toBe(Math.round((t.kcal * 0.27) / 9));
    expect(t.bmi).toBe(Math.round((70 / 1.75 ** 2) * 10) / 10);
  });

  it('gain adds 300 kcal over TDEE; maintain adds nothing', () => {
    const t = targets(profile);
    expect(targets({ ...profile, goal: 'gain' }).kcal).toBe(t.tdee! + 300);
    expect(targets({ ...profile, goal: 'maintain' }).kcal).toBe(t.tdee!);
  });

  it('falls back to 2000 kcal and null BMR when the profile is incomplete', () => {
    const t = targets({});
    expect(t.bmr).toBeNull();
    expect(t.tdee).toBeNull();
    expect(t.kcal).toBe(2000);
    expect(t.carbsG).toBeGreaterThanOrEqual(0);
  });

  it('overrides win over computed values', () => {
    expect(targets({ ...profile, overrides: { kcal: 1800, proteinG: 150 } })).toMatchObject({ kcal: 1800, proteinG: 150 });
  });

  it('carbs never go negative even for a very low calorie override context', () => {
    const t = targets({ ...profile, weightKg: 150, overrides: { kcal: 900 } });
    expect(t.carbsG).toBeGreaterThanOrEqual(50);
  });
});

describe('health model: workout energy', () => {
  it('is monotonic in minutes', () => {
    const a = workoutKcal('running', 20, 3, 70);
    const b = workoutKcal('running', 40, 3, 70);
    const c = workoutKcal('running', 60, 3, 70);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
    expect(b).toBeCloseTo(a * 2, -1);
  });

  it('is monotonic in intensity', () => {
    const values = [1, 2, 3, 4, 5].map((i) => workoutKcal('cycling', 30, i, 70));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThan(values[i - 1]);
  });

  it('is never negative and uses weight', () => {
    expect(workoutKcal('stretching', 10, 1, 60)).toBeGreaterThanOrEqual(0);
    expect(workoutKcal('running', 30, 3, 90)).toBeGreaterThan(workoutKcal('running', 30, 3, 60));
  });
});

describe('health model: dayScore', () => {
  const t: Targets = { kcal: 2000, proteinG: 120, carbsG: 200, fatG: 60, fiberG: 28, steps: 8000, exerciseMinWeek: 150, sleepHours: 7.5, waterMl: 2000, activeKcal: 350 };

  it('returns null total and no parts when there is no data at all', () => {
    const s = dayScore(emptyDay(), t);
    expect(s.total).toBeNull();
    expect(s.parts).toEqual([]);
  });

  it('ignores missing pillars: sleep only gives a single sleep part with the total equal to it', () => {
    const s = dayScore(emptyDay({ sleepHours: 7.5 }), t);
    expect(s.parts.map((p) => p.key)).toEqual(['sleep']);
    expect(s.total).toBe(100);
  });

  it('a pillar with no data does not drag the total down', () => {
    const onlySleep = dayScore(emptyDay({ sleepHours: 7.5 }), t).total;
    const sleepAndNothingElse = dayScore(emptyDay({ sleepHours: 7.5, steps: null, restingHr: null }), t).total;
    expect(sleepAndNothingElse).toBe(onlySleep);
  });

  it('includes nutrition only when meals were logged', () => {
    expect(dayScore(emptyDay({ kcalIn: 2000, proteinG: 120, meals: 0 }), t).parts.some((p) => p.key === 'nutrition')).toBe(false);
    expect(dayScore(emptyDay({ kcalIn: 2000, proteinG: 120, meals: 3 }), t).parts.some((p) => p.key === 'nutrition')).toBe(true);
  });

  it('keeps every part inside 0-100', () => {
    const s = dayScore(emptyDay({ kcalIn: 9000, proteinG: 999, meals: 4, steps: 90000, exerciseMin: 500, sleepHours: 16, restingHr: 30 }), t);
    for (const p of s.parts) { expect(p.value).toBeGreaterThanOrEqual(0); expect(p.value).toBeLessThanOrEqual(100); }
    expect(s.total).toBeGreaterThanOrEqual(0);
    expect(s.total).toBeLessThanOrEqual(100);
  });
});
