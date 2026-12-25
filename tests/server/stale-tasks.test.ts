import { describe, expect, it } from 'vitest';
import { DROP_DAYS, STALE_DAYS, overdueDays, staleAdvice, staleTasks, type StaleInput } from '../../apps/web/lib/stale-tasks';

// Pure rules: no database, no clock. Today is always passed in.

const TODAY = '2026-11-15';
const dueDaysAgo = (n: number): string => {
  const d = new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000);
  return d.toISOString().slice(0, 10);
};
const task = (over: Partial<StaleInput> = {}): StaleInput => ({
  id: 't1',
  title: '写周报',
  status: 'todo',
  dueDate: dueDaysAgo(10),
  priority: 0,
  valueKind: null,
  ...over,
});

describe('constants', () => {
  it('STALE_DAYS is 7 and DROP_DAYS is 30', () => {
    expect(STALE_DAYS).toBe(7);
    expect(DROP_DAYS).toBe(30);
  });
});

describe('overdueDays', () => {
  it('returns 0 for the same day', () => {
    expect(overdueDays('2026-11-15', TODAY)).toBe(0);
  });

  it('returns 1 for one day overdue', () => {
    expect(overdueDays('2026-11-14', TODAY)).toBe(1);
  });

  it('counts across a month end', () => {
    expect(overdueDays('2026-10-31', '2026-11-07')).toBe(7);
  });

  it('counts across a year end', () => {
    expect(overdueDays('2026-12-31', '2027-01-07')).toBe(7);
  });

  it('counts across a leap day', () => {
    expect(overdueDays('2028-02-28', '2028-03-01')).toBe(2);
  });

  it('returns a negative number for a future due date', () => {
    expect(overdueDays('2026-11-20', TODAY)).toBe(-5);
  });

  it('returns null for null, empty, and non-date strings', () => {
    expect(overdueDays(null, TODAY)).toBeNull();
    expect(overdueDays('', TODAY)).toBeNull();
    expect(overdueDays('garbage', TODAY)).toBeNull();
    expect(overdueDays('2026-13-45', TODAY)).toBeNull();
  });

  it('returns null when today is malformed', () => {
    expect(overdueDays('2026-11-01', 'garbage')).toBeNull();
  });

  // Well-formed but impossible date. V8 rolls 2026-02-30 over to 2026-03-02 instead of rejecting it.
  // Documents the actual behaviour; if this is judged a defect, the assertion is kept to show it.
  // It returned 0 before the fix of 2026-11-15; an impossible date is unknown, not a nearby day.
  it('returns null for a well-formed impossible date (2026-02-30)', () => {
    expect(overdueDays('2026-02-30', '2026-03-02')).toBeNull();
    expect(overdueDays('2026-03-01', '2026-02-30')).toBeNull();
  });
});

describe('staleAdvice gating', () => {
  it('returns null at 6 days overdue', () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(6) }), TODAY)).toBeNull();
  });

  it('returns null when not overdue', () => {
    expect(staleAdvice(task({ dueDate: '2026-11-20' }), TODAY)).toBeNull();
  });

  it('returns null with no due date', () => {
    expect(staleAdvice(task({ dueDate: null }), TODAY)).toBeNull();
  });

  it('returns null when status is done', () => {
    expect(staleAdvice(task({ status: 'done' }), TODAY)).toBeNull();
  });

  it.each(['habit', 'deadline', 'anniversary'])('returns null for kind %s', (kind) => {
    expect(staleAdvice(task({ kind }), TODAY)).toBeNull();
  });

  it('returns null for a 复查： recheck title', () => {
    expect(staleAdvice(task({ title: '复查：体检报告' }), TODAY)).toBeNull();
  });

  it('treats kind undefined or null as a normal todo', () => {
    const base = task({ dueDate: dueDaysAgo(10), valueKind: 'maintain' });
    const undef = staleAdvice({ ...base, kind: undefined }, TODAY);
    const nul = staleAdvice({ ...base, kind: null }, TODAY);
    expect(undef).not.toBeNull();
    expect(nul).not.toBeNull();
    expect(undef!.advice).toBe('decide');
    expect(nul!.advice).toBe('decide');
  });

  it('returns a result at exactly 7 days (boundary)', () => {
    const r = staleAdvice(task({ dueDate: dueDaysAgo(7) }), TODAY);
    expect(r).not.toBeNull();
    expect(r!.days).toBe(7);
  });
});

describe('staleAdvice rules', () => {
  it("valueKind 'consume' → drop even at 7 days", () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(7), valueKind: 'consume' }), TODAY)!.advice).toBe('drop');
  });

  it("valueKind 'consume' wins over priority 2", () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(7), valueKind: 'consume', priority: 2 }), TODAY)!.advice).toBe('drop');
  });

  it("valueKind 'compound' → shrink at 7 days", () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(7), valueKind: 'compound' }), TODAY)!.advice).toBe('shrink');
  });

  it("valueKind 'compound' → shrink at 90 days, never drop", () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(90), valueKind: 'compound' }), TODAY)!.advice).toBe('shrink');
  });

  it('priority > 0 with valueKind null → shrink', () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(10), priority: 1, valueKind: null }), TODAY)!.advice).toBe('shrink');
  });

  it("unclassified (null) at 7-29 days → decide", () => {
    for (const n of [7, 15, 29]) {
      expect(staleAdvice(task({ dueDate: dueDaysAgo(n), valueKind: null }), TODAY)!.advice).toBe('decide');
    }
  });

  it("'maintain' priority 0 at 7-29 days → decide", () => {
    for (const n of [7, 20, 29]) {
      expect(staleAdvice(task({ dueDate: dueDaysAgo(n), valueKind: 'maintain' }), TODAY)!.advice).toBe('decide');
    }
  });

  it('unclassified priority 0 at exactly 30 days → drop', () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(30), valueKind: null }), TODAY)!.advice).toBe('drop');
  });

  it("'maintain' priority 0 at 45 days → drop", () => {
    expect(staleAdvice(task({ dueDate: dueDaysAgo(45), valueKind: 'maintain' }), TODAY)!.advice).toBe('drop');
  });

  it('reason contains the day count, is non-empty Chinese, and has no undefined or NaN', () => {
    const cases = [
      task({ dueDate: dueDaysAgo(7), valueKind: 'consume' }),
      task({ dueDate: dueDaysAgo(12), valueKind: 'compound' }),
      task({ dueDate: dueDaysAgo(9), priority: 1 }),
      task({ dueDate: dueDaysAgo(20) }),
      task({ dueDate: dueDaysAgo(40) }),
    ];
    for (const t of cases) {
      const r = staleAdvice(t, TODAY)!;
      expect(r.reason.length).toBeGreaterThan(0);
      expect(r.reason).toContain(String(r.days));
      expect(r.reason).toMatch(/[一-鿿]/);
      expect(r.reason).not.toContain('undefined');
      expect(r.reason).not.toContain('NaN');
    }
  });
});

describe('staleTasks', () => {
  it('returns [] for empty input', () => {
    expect(staleTasks([], TODAY)).toEqual([]);
  });

  it('sorts by days descending', () => {
    const a = task({ id: 'a', dueDate: dueDaysAgo(8) });
    const b = task({ id: 'b', dueDate: dueDaysAgo(50) });
    const c = task({ id: 'c', dueDate: dueDaysAgo(20) });
    const out = staleTasks([a, b, c], TODAY);
    expect(out.map((x) => x.task.id)).toEqual(['b', 'c', 'a']);
    expect(out.map((x) => x.days)).toEqual([50, 20, 8]);
  });

  it('excludes non-stale tasks', () => {
    const fresh = task({ id: 'fresh', dueDate: dueDaysAgo(3) });
    const future = task({ id: 'future', dueDate: '2026-12-01' });
    const done = task({ id: 'done', status: 'done', dueDate: dueDaysAgo(30) });
    const stale = task({ id: 'stale', dueDate: dueDaysAgo(9) });
    expect(staleTasks([fresh, future, done, stale], TODAY).map((x) => x.task.id)).toEqual(['stale']);
  });

  it('uses a default limit of 5', () => {
    const many = Array.from({ length: 8 }, (_, i) => task({ id: `t${i}`, dueDate: dueDaysAgo(10 + i) }));
    expect(staleTasks(many, TODAY)).toHaveLength(5);
  });

  it('respects a custom limit of 2', () => {
    const many = Array.from({ length: 8 }, (_, i) => task({ id: `t${i}`, dueDate: dueDaysAgo(10 + i) }));
    const out = staleTasks(many, TODAY, 2);
    expect(out).toHaveLength(2);
    expect(out[0].days).toBe(17);
  });

  it('returns the original task object by reference', () => {
    const t = task({ dueDate: dueDaysAgo(10) });
    const out = staleTasks([t], TODAY);
    expect(out[0].task).toBe(t);
  });
});
