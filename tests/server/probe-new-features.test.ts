import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Probe: defects in the newest endpoints (beliefs, training, task value, growth, journal lessons, map freshness,
// dashboard attention). Assertions describe CORRECT behaviour; failing cases are real defects and must stay.
// Isolated throwaway database. No model calls: ai.generate is stubbed and must never be reached.

let t: TestApp;
const aiSpy = vi.fn(async () => { throw new Error('model call attempted during probe'); });

beforeAll(async () => {
  t = await setupTestApp({ prefix: 'sunos_probe' });
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(aiSpy as any);
}, 120_000);
afterAll(async () => { await t?.close(); });

const NIL = '00000000-0000-4000-8000-000000000000';
const isChinese = (s: unknown) => typeof s === 'string' && /[一-龥]/.test(s);

async function newBelief(body: Record<string, unknown> = {}) {
  const res = await t.call('POST', '/api/beliefs', { statement: '探针判断', ...body });
  expect(res.status).toBe(201);
  return res.body as { id: string; status: string; mapId: string | null; recheckOn: string | null; due: boolean };
}

/** Asserts a client error with a Chinese message (never 500). */
function expect4xxChinese(res: { status: number; body: any; raw: string }) {
  expect(res.status, `body: ${res.raw.slice(0, 300)}`).toBeGreaterThanOrEqual(400);
  expect(res.status, `body: ${res.raw.slice(0, 300)}`).toBeLessThan(500);
  expect(isChinese(res.body?.error?.message), `message not Chinese: ${res.raw.slice(0, 300)}`).toBe(true);
}

describe('beliefs: dates', () => {
  it.each(['2026-02-30', '2026-13-01', '', 'abc', '2026-1-1', '2026-11-14T10:00'])('rejects recheckOn %j', async (d) => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: '日期探针', recheckOn: d }));
  });

  // Dates are limited to years 1900-2999 (http.ts isCalendarDate, 2026-11-14): out-of-range years are typos and broke date
  // arithmetic. They are refused with a Chinese 400, never a 500; the edges of the range are accepted.
  it('accepts dates at the edges of 1900-2999 and refuses years outside it with a Chinese 400', async () => {
    for (const d of ['1900-01-01', '2999-12-31']) {
      const res = await t.call('POST', '/api/beliefs', { statement: `远日期 ${d}`, recheckOn: d });
      expect(res.status, `recheckOn ${d}: ${res.raw.slice(0, 200)}`).toBe(201);
    }
    for (const d of ['0001-01-01', '1899-12-31', '3000-01-01', '9999-12-31']) {
      const res = await t.call('POST', '/api/beliefs', { statement: `远日期 ${d}`, recheckOn: d });
      expect(res.status, `recheckOn ${d}: ${res.raw.slice(0, 200)}`).toBe(400);
      expect(res.raw).toContain('1900 到 2999');
    }
  });

  it('list ?due=1 and ?status with a far-future belief do not 500', async () => {
    expect((await t.call('GET', '/api/beliefs?due=1')).status).toBe(200);
    expect((await t.call('GET', '/api/beliefs?status=active')).status).toBe(200);
  });

  it.each(['bogus', 'active,confirmed', '<script>'])('rejects ?status=%s', async (s) => {
    expect4xxChinese(await t.call('GET', `/api/beliefs?status=${encodeURIComponent(s)}`));
  });

  it('rejects ?due values other than 1', async () => {
    expect4xxChinese(await t.call('GET', '/api/beliefs?due=0'));
  });

  it('rejects a bad ?mapId uuid', async () => {
    expect4xxChinese(await t.call('GET', '/api/beliefs?mapId=not-a-uuid'));
  });
});

describe('beliefs: create input', () => {
  it('rejects a missing body', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs'));
  });

  it.each([['string', 'abc'], ['array', [1, 2]], ['null', null], ['number', 42]])('rejects a body that is %s', async (_n, body) => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', body as any));
  });

  it('rejects a numeric statement and an array statement', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 123 }));
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: ['a'] }));
  });

  it('rejects an empty and a whitespace-only statement', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: '' }));
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: '   \n\t ' }));
  });

  it('rejects a 10k-character statement and accepts a 500-char one', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'x'.repeat(10_000) }));
    expect((await t.call('POST', '/api/beliefs', { statement: 'y'.repeat(500) })).status).toBe(201);
  });

  it('accepts emoji in statement and basis', async () => {
    const b = await newBelief({ statement: '🚀📉 emoji 判断 🙂', basis: '🧪'.repeat(100) });
    expect(b.status).toBe('active');
  });

  it('rejects a 10k-character basis', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: '长依据', basis: 'b'.repeat(10_000) }));
  });

  it('rejects probability as a string, null-ish strings and out-of-range numbers', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'p', probability: '0.5' }));
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'p', probability: [0.5] }));
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'p', probability: -0.0001 }));
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'p', probability: 1.0001 }));
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'p', probability: 'NaN' }));
  });

  it('accepts probability exactly 0 and 1, and null', async () => {
    const zero = await t.call('POST', '/api/beliefs', { statement: 'p0', probability: 0 });
    const one = await t.call('POST', '/api/beliefs', { statement: 'p1', probability: 1 });
    const none = await t.call('POST', '/api/beliefs', { statement: 'pn', probability: null });
    expect(zero.status).toBe(201);
    expect(zero.body.probability).toBe(0);
    expect(one.status).toBe(201);
    expect(one.body.probability).toBe(1);
    expect(none.status).toBe(201);
    expect(none.body.probability).toBeNull();
  });

  it('rejects a bad mapId format and a non-existent mapId with 4xx', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'm', mapId: 'nope' }));
    const missing = await t.call('POST', '/api/beliefs', { statement: 'm', mapId: NIL });
    expect(missing.status).toBe(404);
    expect(isChinese(missing.body?.error?.message)).toBe(true);
  });

  it('rejects an invalid confidence and an unknown source', async () => {
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'c', confidence: 'very' }));
    expect4xxChinese(await t.call('POST', '/api/beliefs', { statement: 'c', source: 'hacker' }));
  });
});

describe('beliefs: patch and delete', () => {
  it('404 / 400 for patch on missing or malformed id', async () => {
    const missing = await t.call('PATCH', `/api/beliefs/${NIL}`, { statement: '改' });
    expect(missing.status).toBe(404);
    expect4xxChinese(await t.call('PATCH', '/api/beliefs/not-a-uuid', { statement: '改' }));
  });

  it('rejects an empty patch and a null statement', async () => {
    const b = await newBelief();
    expect4xxChinese(await t.call('PATCH', `/api/beliefs/${b.id}`, {}));
    expect4xxChinese(await t.call('PATCH', `/api/beliefs/${b.id}`, { statement: null }));
    expect4xxChinese(await t.call('PATCH', `/api/beliefs/${b.id}`, { recheckOn: '2026-02-30' }));
  });

  it('404 / 400 for delete on missing or malformed id; second delete is 404', async () => {
    const b = await newBelief();
    expect((await t.call('DELETE', `/api/beliefs/${b.id}`)).status).toBe(200);
    expect((await t.call('DELETE', `/api/beliefs/${b.id}`)).status).toBe(404);
    expect((await t.call('DELETE', `/api/beliefs/${NIL}`)).status).toBe(404);
    expect4xxChinese(await t.call('DELETE', '/api/beliefs/not-a-uuid'));
  });
});

describe('beliefs: review', () => {
  it('rejects bad verdict, empty outcome, whitespace outcome, and revised without revisedTo', async () => {
    const b = await newBelief();
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'maybe', outcome: 'x' }));
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: '' }));
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: '   ' }));
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'revised', outcome: 'x' }));
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: 'x', nextRecheckOn: '2026-02-30' }));
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: 'x', nextRecheckOn: 'soon' }));
  });

  it('rejects a missing body and a non-object body', async () => {
    const b = await newBelief();
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`));
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, 'confirmed' as any));
    expect4xxChinese(await t.call('POST', `/api/beliefs/${b.id}/review`, [{ verdict: 'confirmed' }] as any));
  });

  it('404 for a non-existent id, 400 for a malformed one', async () => {
    expect((await t.call('POST', `/api/beliefs/${NIL}/review`, { verdict: 'confirmed', outcome: 'x' })).status).toBe(404);
    expect4xxChinese(await t.call('POST', '/api/beliefs/not-a-uuid/review', { verdict: 'confirmed', outcome: 'x' }));
  });

  it('review on a deleted belief is 404 and does not resurrect it', async () => {
    const b = await newBelief();
    expect((await t.call('DELETE', `/api/beliefs/${b.id}`)).status).toBe(200);
    const res = await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: '已删除后复查' });
    expect(res.status).toBe(404);
    const after = await t.call('GET', `/api/beliefs/${b.id}`);
    expect(after.status).toBe(404);
  });

  it('reviewing the same belief twice concurrently: exactly one succeeds, the other is 409', async () => {
    const b = await newBelief({ statement: '并发复查' });
    const [r1, r2] = await Promise.all([
      t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: '甲' }),
      t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'refuted', outcome: '乙' }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses, `${r1.raw.slice(0, 200)} | ${r2.raw.slice(0, 200)}`).toEqual([200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(isChinese(loser.body?.error?.message)).toBe(true);
    const final = await t.call('GET', `/api/beliefs/${b.id}`);
    expect(final.body.belief.reviews).toHaveLength(1);
  });

  it('a settled belief cannot be reviewed again (409)', async () => {
    const b = await newBelief();
    expect((await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: 'x' })).status).toBe(200);
    const again = await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'refuted', outcome: 'y' });
    expect(again.status).toBe(409);
  });

  it('holds keeps it active and moves recheck to the given date', async () => {
    const b = await newBelief({ recheckOn: '2000-01-01' });
    const res = await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'holds', outcome: '仍成立', nextRecheckOn: '2099-01-01' });
    expect(res.status).toBe(200);
    expect(res.body.belief.status).toBe('active');
    expect(res.body.belief.recheckOn).toBe('2099-01-01');
    expect(res.body.belief.due).toBe(false);
  });

  it('revision chain A -> B -> C: C history is [A, B] oldest first', async () => {
    const a = await newBelief({ statement: 'A 原判断' });
    const rA = await t.call('POST', `/api/beliefs/${a.id}/review`, { verdict: 'revised', outcome: '现实不同', revisedTo: 'B 修正一' });
    expect(rA.status).toBe(200);
    const bId = rA.body.next.id;
    const rB = await t.call('POST', `/api/beliefs/${bId}/review`, { verdict: 'revised', outcome: '又不对', revisedTo: 'C 修正二' });
    expect(rB.status).toBe(200);
    const cId = rB.body.next.id;
    const c = await t.call('GET', `/api/beliefs/${cId}`);
    expect(c.status).toBe(200);
    expect(c.body.history.map((h: any) => h.statement)).toEqual(['A 原判断', 'B 修正一']);
    expect(c.body.belief.previousId).toBe(bId);
  });

  it('review on a revised (settled) belief is 409', async () => {
    const a = await newBelief({ statement: '已修正' });
    await t.call('POST', `/api/beliefs/${a.id}/review`, { verdict: 'revised', outcome: 'x', revisedTo: 'y' });
    expect((await t.call('POST', `/api/beliefs/${a.id}/review`, { verdict: 'confirmed', outcome: 'z' })).status).toBe(409);
  });
});

describe('beliefs: map reference', () => {
  it('deleting a map referenced by a belief nulls belief.mapId and the list still works', async () => {
    const map = await t.call('POST', '/api/maps', { kind: 'knowledge', title: '探针地图' });
    expect(map.status).toBe(200);
    const mapId = map.body.map.id;
    const b = await newBelief({ statement: '挂在地图上的判断', mapId });
    expect(b.mapId).toBe(mapId);
    const del = await t.call('DELETE', `/api/maps/${mapId}`);
    expect(del.status).toBe(200);
    const got = await t.call('GET', `/api/beliefs/${b.id}`);
    expect(got.status).toBe(200);
    expect(got.body.belief.mapId).toBeNull();
    const list = await t.call('GET', '/api/beliefs');
    expect(list.status).toBe(200);
    expect(list.body.items.some((x: any) => x.id === b.id && x.mapId === null)).toBe(true);
    expect((await t.call('GET', `/api/beliefs?mapId=${mapId}`)).status).toBe(200);
  });
});

describe('training: GET ?day', () => {
  it.each(['2026-02-30', '2026-13-01', '', 'abc', '2026-11-14T10:00:00Z', '2026-11-14 10:00'])('rejects day %j', async (d) => {
    expect4xxChinese(await t.call('GET', `/api/training?day=${encodeURIComponent(d)}`));
  });

  it('accepts a valid day and returns a 7-day week', async () => {
    const res = await t.call('GET', '/api/training?day=2026-11-14');
    expect(res.status).toBe(200);
    expect(res.body.week).toHaveLength(7);
    expect(res.body.week.at(-1).day).toBe('2026-11-14');
    expect(res.body.today.day).toBe('2026-11-14');
  });

  it('far past year 0001 is refused with a Chinese 400, not a 500', async () => {
    const res = await t.call('GET', '/api/training?day=0001-01-03');
    expect(res.status, res.raw.slice(0, 200)).toBe(400);
    expect(res.raw).toContain('1900 到 2999');
  });

  it('far future 9999-12-31 does not 500', async () => {
    const res = await t.call('GET', '/api/training?day=9999-12-31');
    expect(res.status, res.raw.slice(0, 200)).toBeLessThan(500);
  });
});

describe('training: PUT /api/training/:day/:item', () => {
  it('rejects bad day, bad item, and malformed day', async () => {
    expect4xxChinese(await t.call('PUT', '/api/training/2026-02-30/info', { done: false }));
    expect4xxChinese(await t.call('PUT', '/api/training/abc/info', { done: false }));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/nonsense', { done: false }));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/__proto__', { done: false }));
  });

  it('rejects future days', async () => {
    expect4xxChinese(await t.call('PUT', '/api/training/2099-01-01/info', { done: true, note: '未来' }));
  });

  it('rejects checking without a note, and whitespace-only note', async () => {
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', { done: true }));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', { done: true, note: '   ' }));
  });

  it('rejects missing body, null body, string body, array body, and wrong types', async () => {
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info'));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', null as any));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', 'done' as any));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', [{ done: true }] as any));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', { done: 'true', note: 'x' }));
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', { done: true, note: 12345 }));
  });

  it('rejects a 10k-character note', async () => {
    expect4xxChinese(await t.call('PUT', '/api/training/2026-11-10/info', { done: true, note: 'n'.repeat(10_000) }));
  });

  it('accepts emoji notes', async () => {
    const res = await t.call('PUT', '/api/training/2026-11-10/info', { done: true, note: '🌱 看到一条好信息' });
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.id === 'info');
    expect(item.done).toBe(true);
    expect(item.note).toBe('🌱 看到一条好信息');
  });

  it('unchecking an item that was never checked succeeds and leaves it undone', async () => {
    const res = await t.call('PUT', '/api/training/2026-11-11/mechanism', { done: false });
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.id === 'mechanism');
    expect(item.done).toBe(false);
    expect(item.note).toBe('');
  });

  it('two concurrent PUTs on the same item both succeed and the stored state is one of them', async () => {
    const [a, b] = await Promise.all([
      t.call('PUT', '/api/training/2026-11-12/bias', { done: true, note: '甲' }),
      t.call('PUT', '/api/training/2026-11-12/bias', { done: true, note: '乙' }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const day = await t.call('GET', '/api/training?day=2026-11-12');
    const item = day.body.today.items.find((i: any) => i.id === 'bias');
    expect(['甲', '乙']).toContain(item.note);
    expect(item.done).toBe(true);
  });

  it('a manual check is visible in the 7-day week totals', async () => {
    const res = await t.call('GET', '/api/training?day=2026-11-12');
    expect(res.body.week.find((w: any) => w.day === '2026-11-12').done).toBeGreaterThanOrEqual(1);
  });
});

describe('tasks value: ?days', () => {
  it('default and valid days return 200', async () => {
    const res = await t.call('GET', '/api/tasks/value?days=7');
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(7);
    expect((await t.call('GET', '/api/tasks/value')).status).toBe(200);
  });

  it.each(['0', '-5', 'x', '1.5', '1e3', ''])('days=%j is either a 400 or ignored, never 500', async (d) => {
    const res = await t.call('GET', `/api/tasks/value?days=${encodeURIComponent(d)}`);
    expect(res.status).toBeLessThan(500);
  });

  it('days=0 and days=-5 are rejected with 4xx rather than silently clamped', async () => {
    expect4xxChinese(await t.call('GET', '/api/tasks/value?days=0'));
    expect4xxChinese(await t.call('GET', '/api/tasks/value?days=-5'));
  });

  it('days=x is rejected with a Chinese 4xx', async () => {
    expect4xxChinese(await t.call('GET', '/api/tasks/value?days=x'));
  });
});

describe('growth', () => {
  it('returns numeric counters and judgment stats', async () => {
    const res = await t.call('GET', '/api/growth');
    expect(res.status).toBe(200);
    for (const k of ['mastered', 'maps', 'rules', 'analyses']) expect(typeof res.body[k]).toBe('number');
    expect(typeof res.body.judgments.total).toBe('number');
    expect(res.body.judgments.total).toBeGreaterThan(0);
    if (res.body.judgments.hitRate !== null) expect(res.body.judgments.hitRate).toBeLessThanOrEqual(1);
  });
});

describe('journal lessons', () => {
  it('returns only lessons with a string rule, newest first, and survives malformed lesson data', async () => {
    await t.db.query(`INSERT INTO journal_entries(entry_date, kind, title, data) VALUES
      ('2026-11-01','reflection','好规则', '{"lesson":{"rule":"先看现金流"}}'),
      ('2026-11-02','reflection','坏规则', '{"lesson":{"rule":42}}'),
      ('2026-11-03','reflection','空规则', '{"lesson":null}'),
      ('2026-11-04','reflection','字符串', '{"lesson":"just text"}'),
      ('2026-11-05','reflection','数组', '{"lesson":[1,2]}')`);
    const res = await t.call('GET', '/api/journal/lessons');
    expect(res.status).toBe(200);
    expect(res.body.items.map((x: any) => x.rule)).toEqual(['先看现金流']);
    expect(res.body.items[0].day).toBe('2026-11-01');
  });
});

describe('maps: freshness', () => {
  it('404 for a missing id, 400 for a malformed id', async () => {
    expect((await t.call('GET', `/api/maps/${NIL}`)).status).toBe(404);
    expect4xxChinese(await t.call('GET', '/api/maps/not-a-uuid'));
  });

  it('a fresh knowledge map is not stale; a mind map has null freshness', async () => {
    const k = await t.call('POST', '/api/maps', { kind: 'knowledge', title: '新知识地图' });
    const kf = await t.call('GET', `/api/maps/${k.body.map.id}`);
    expect(kf.status).toBe(200);
    expect(kf.body.freshness.stale).toBe(false);
    expect(kf.body.freshness.limitDays).toBe(365);
    const m = await t.call('POST', '/api/maps', { kind: 'mind', title: '思维地图' });
    const mf = await t.call('GET', `/api/maps/${m.body.map.id}`);
    expect(mf.body.freshness).toBeNull();
  });

  it('a market map created 200 days ago is stale with a 90-day limit', async () => {
    const d = await t.call('POST', '/api/maps', { kind: 'life', title: '旧决策地图' });
    const id = d.body.map.id;
    await t.db.query("UPDATE maps SET created_at = now() - interval '200 days' WHERE id=$1", [id]);
    const res = await t.call('GET', `/api/maps/${id}`);
    expect(res.body.freshness.stale).toBe(true);
    expect(res.body.freshness.limitDays).toBe(90);
    expect(res.body.freshness.ageDays).toBeGreaterThanOrEqual(199);
  });
});

describe('dashboard attention', () => {
  it('a due belief shows up as kind belief; a stale market map shows as kind stale', async () => {
    await newBelief({ statement: '到期判断探针', recheckOn: '2000-01-01' });
    const m = await t.call('POST', '/api/maps', { kind: 'life', title: '过期决策探针' });
    await t.db.query("UPDATE maps SET created_at = now() - interval '200 days', updated_at = now(), meta = jsonb_set(meta, '{atlas}', '{\"intent\":\"decide\"}') WHERE id=$1", [m.body.map.id]);
    const res = await t.call('GET', '/api/dashboard');
    expect(res.status).toBe(200);
    const attention: any[] = res.body.attention ?? [];
    expect(attention.some((a) => a.kind === 'belief' && a.title.includes('到期判断探针'))).toBe(true);
    expect(attention.some((a) => a.kind === 'stale' && a.title.includes('过期决策探针'))).toBe(true);
  });

  it('a belief that was revised or settled does not appear as a belief attention item', async () => {
    const b = await newBelief({ statement: '已结清到期探针', recheckOn: '2000-01-01' });
    await t.call('POST', `/api/beliefs/${b.id}/review`, { verdict: 'confirmed', outcome: 'x' });
    const attention: any[] = (await t.call('GET', '/api/dashboard')).body.attention ?? [];
    expect(attention.some((a) => a.kind === 'belief' && a.title.includes('已结清到期探针'))).toBe(false);
  });
});
