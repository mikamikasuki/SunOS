import { describe, expect, it } from 'vitest';
import { anniversary, cleanConfig, convertMoney, defaultConfig, kitById, kits, localDeadline, nextDate } from '../../apps/server/src/lifestyle/kits.js';

describe('nextDate', () => {
  it('steps days, including intervals', () => {
    expect(nextDate({ every: 'day' }, '2026-10-20', '2026-10-24')).toBe('2026-10-25');
    expect(nextDate({ every: 'day' }, '2026-10-20', '2026-10-24', true)).toBe('2026-10-24');
    expect(nextDate({ every: 'day', interval: 3 }, '2026-10-20', '2026-10-24')).toBe('2026-10-26');
  });
  it('finds the next chosen weekday', () => {
    // 2026-10-24 is a Saturday.
    expect(nextDate({ every: 'week', weekdays: [1, 3, 5] }, '2026-10-01', '2026-10-24')).toBe('2026-10-26');
    expect(nextDate({ every: 'week', weekdays: [6] }, '2026-10-01', '2026-10-24', true)).toBe('2026-10-24');
    expect(nextDate({ every: 'week', weekdays: [6] }, '2026-10-01', '2026-10-24')).toBe('2026-10-31');
  });
  it('clamps month ends and keeps the anchor day', () => {
    expect(nextDate({ every: 'month' }, '2026-01-31', '2026-01-31')).toBe('2026-02-28');
    expect(nextDate({ every: 'month' }, '2026-01-31', '2026-02-28')).toBe('2026-03-31');
  });
  it('handles leap-day anniversaries', () => {
    expect(nextDate({ every: 'year' }, '2024-02-29', '2026-01-01')).toBe('2026-02-28');
    expect(nextDate({ every: 'year' }, '2024-02-29', '2027-03-01')).toBe('2028-02-29');
  });
});

describe('anniversary', () => {
  it('counts days together from day one, and the next anniversary and milestone', () => {
    const a = anniversary('2025-05-20', '2026-10-24');
    expect(a.together).toBe(523);
    expect(a.nextAnniversary).toBe('2027-05-20');
    expect(a.years).toBe(2);
    expect(a.milestone).toEqual({ day: 666, date: '2027-03-16', inDays: 143 });
    expect(anniversary('2026-10-24', '2026-10-24')).toMatchObject({ together: 1, nextAnniversary: '2026-10-24', inDays: 0 });
  });
});

describe('localDeadline', () => {
  it('converts AoE to Beijing time, which is the next day', () => {
    expect(localDeadline('2026-11-14', '23:59', 'AoE')).toMatchObject({ date: '2026-11-15', time: '19:59', zone: 'AoE', shifted: true, unresolved: false });
  });
  it('reads UTC offsets and defaults to local midnight-ish', () => {
    expect(localDeadline('2026-11-14', '12:00', 'UTC-5')).toMatchObject({ date: '2026-11-15', time: '01:00' });
    expect(localDeadline('2026-11-14', undefined, undefined)).toMatchObject({ date: '2026-11-14', time: '23:59', shifted: false });
    expect(localDeadline('2026-11-14', '09:00', 'PST', -480)).toMatchObject({ date: '2026-11-14', time: '09:00' });
  });
});

describe('kits', () => {
  it('every kit plans tasks from its defaults', () => {
    for (const k of kits) {
      const plan = k.plan(defaultConfig(k));
      expect(plan.length).toBeGreaterThan(0);
      for (const t of plan) expect(t.title).toBeTruthy();
    }
  });
  it('薄肌 creates one weekly habit per chosen exercise on the chosen days', () => {
    const k = kitById('boji')!;
    const { config, errors } = cleanConfig(k, { exercises: ['pushup', 'run', 'nope'], weekdays: [2, 4, 9] });
    expect(errors).toEqual([]);
    expect(config).toEqual({ exercises: ['pushup', 'run'], weekdays: [2, 4] });
    const plan = k.plan(config);
    expect(plan.map((p) => p.title)).toEqual(['薄肌 · 俯卧撑 3 组 × 12 个', '薄肌 · 慢跑 5 公里，能说话的配速']);
    expect(plan[0].repeat).toEqual({ every: 'week', weekdays: [2, 4] });
    expect(plan[1].meta).toMatchObject({ minutes: 35, activity: 'running', logWorkout: true });
  });
  it('rejects bad configs with field names', () => {
    expect(cleanConfig(kitById('dashui')!, { goalMl: 100 }).errors[0]).toContain('每天喝多少');
    expect(cleanConfig(kitById('dajiao')!, { bedtime: '25:00' }).errors[0]).toContain('几点前上床');
    expect(cleanConfig(kitById('boji')!, { exercises: [] }).errors[0]).toContain('动作');
  });
});

describe('convertMoney', () => {
  it('expresses an amount in iPhones, Teslas and Sam trips, rounded down to one decimal', () => {
    const r = Object.fromEntries(convertMoney(50000).map((x) => [x.id, x.count]));
    expect(r.iphone).toBe(5.5);
    expect(r.tesla).toBe(0.2);
    expect(r.sam).toBe(83.3);
    expect(convertMoney(100, [{ id: 'x', label: 'x', unit: '个', price: 0, note: '' }])).toEqual([]);
  });
});
