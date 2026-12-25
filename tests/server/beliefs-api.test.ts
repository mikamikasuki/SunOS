import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 判断簿 API: judgments with a basis, a recheck date, reviews that settle them, and calibration by confidence.

let t: TestApp;

beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_beliefs' }); }, 120_000);
afterAll(async () => { await t?.close(); });

async function create(body: Record<string, unknown>) {
  const res = await t.call('POST', '/api/beliefs', { statement: '默认判断', ...body });
  expect(res.status).toBe(201);
  return res.body;
}

async function review(id: string, body: Record<string, unknown>) {
  return t.call('POST', `/api/beliefs/${id}/review`, { outcome: '现实结果', ...body });
}

describe('POST /api/beliefs', () => {
  it('creates a judgment with defaults', async () => {
    const b = await create({ statement: '租金下降会带动消费' });
    expect(b).toMatchObject({
      statement: '租金下降会带动消费', confidence: '中', source: 'manual', status: 'active', reviews: [],
      basis: '', conditions: '', recheckOn: null, mapId: null, previousId: null, due: false,
    });
  });

  it('rejects an empty statement with the Chinese message', async () => {
    const res = await t.call('POST', '/api/beliefs', { statement: '   ' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('判断不能为空');
  });

  it('rejects an unknown mapId with 404', async () => {
    const res = await t.call('POST', '/api/beliefs', { statement: 'x', mapId: '00000000-0000-4000-8000-000000000000' });
    expect(res.status).toBe(404);
  });

  it('attaches to an existing map and reports its title', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'knowledge', title: '判断测试地图' })).body;
    const b = await create({ statement: '地图相关判断', mapId: map.map.id });
    expect(b.mapId).toBe(map.map.id);
    expect(b.mapTitle).toBe('判断测试地图');
  });
});

describe('GET /api/beliefs', () => {
  it('lists judgments, flags due ones and filters with ?due=1', async () => {
    const dueOne = await create({ statement: '到期判断', recheckOn: addDays(today(), -1) });
    const todayOne = await create({ statement: '今天复查', recheckOn: today() });
    const later = await create({ statement: '未到期判断', recheckOn: addDays(today(), 5) });

    const all = (await t.call('GET', '/api/beliefs')).body;
    const byId = new Map(all.items.map((b: any) => [b.id, b]));
    expect((byId.get(dueOne.id) as any).due).toBe(true);
    expect((byId.get(todayOne.id) as any).due).toBe(true);
    expect((byId.get(later.id) as any).due).toBe(false);

    const due = (await t.call('GET', '/api/beliefs?due=1')).body;
    const dueIds = due.items.map((b: any) => b.id);
    expect(dueIds).toEqual(expect.arrayContaining([dueOne.id, todayOne.id]));
    expect(dueIds).not.toContain(later.id);
    expect(due.items.every((b: any) => b.status === 'active' && b.due === true)).toBe(true);
  });

  it('counts active and changed (refuted or revised) judgments from the database', async () => {
    const body = (await t.call('GET', '/api/beliefs')).body;
    const rows = (await t.db.query('SELECT status FROM beliefs')).rows as Array<{ status: string }>;
    expect(body.counts.active).toBe(rows.filter((r) => r.status === 'active').length);
    expect(body.counts.changed).toBe(rows.filter((r) => r.status === 'refuted' || r.status === 'revised').length);
  });
});

describe('PATCH /api/beliefs/:id', () => {
  it('edits fields', async () => {
    const b = await create({ statement: '原判断', confidence: '低' });
    const res = await t.call('PATCH', `/api/beliefs/${b.id}`, { statement: '改后的判断', confidence: '高', recheckOn: '2030-01-02', conditions: '若利率上升' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ statement: '改后的判断', confidence: '高', recheckOn: '2030-01-02', conditions: '若利率上升' });
  });

  it('rejects an empty body with 400', async () => {
    const b = await create({});
    expect((await t.call('PATCH', `/api/beliefs/${b.id}`, {})).status).toBe(400);
  });

  it('returns 404 for an unknown id', async () => {
    expect((await t.call('PATCH', '/api/beliefs/00000000-0000-4000-8000-000000000000', { statement: 'x' })).status).toBe(404);
  });
});

describe('POST /api/beliefs/:id/review', () => {
  it('holds keeps the judgment active, appends a review and moves the recheck date', async () => {
    const b = await create({ statement: '仍成立的判断', recheckOn: addDays(today(), -2) });
    const res = await review(b.id, { verdict: 'holds', outcome: '还在', nextRecheckOn: '2031-06-01' });
    expect(res.status).toBe(200);
    expect(res.body.belief.status).toBe('active');
    expect(res.body.belief.recheckOn).toBe('2031-06-01');
    expect(res.body.belief.due).toBe(false);
    expect(res.body.belief.reviews).toHaveLength(1);
    expect(res.body.belief.reviews[0]).toMatchObject({ verdict: 'holds', outcome: '还在' });
    expect(res.body.next).toBeNull();
  });

  it('holds without nextRecheckOn clears the recheck date', async () => {
    const b = await create({ recheckOn: addDays(today(), -1) });
    const res = await review(b.id, { verdict: 'holds', outcome: '还在' });
    expect(res.body.belief.recheckOn).toBeNull();
    expect(res.body.belief.status).toBe('active');
  });

  it('confirmed settles the judgment', async () => {
    const b = await create({ statement: '会被证实' });
    const res = await review(b.id, { verdict: 'confirmed', outcome: '确实发生了' });
    expect(res.status).toBe(200);
    expect(res.body.belief.status).toBe('confirmed');
  });

  it('refuted settles the judgment and keeps it', async () => {
    const b = await create({ statement: '会被推翻' });
    const res = await review(b.id, { verdict: 'refuted', outcome: '没有发生' });
    expect(res.status).toBe(200);
    expect(res.body.belief.status).toBe('refuted');
    expect((await t.call('GET', `/api/beliefs/${b.id}`)).body.belief.status).toBe('refuted');
  });

  it('a second review on a settled judgment is 409 BELIEF_SETTLED', async () => {
    const b = await create({ statement: '只能复查一次' });
    expect((await review(b.id, { verdict: 'confirmed', outcome: 'a' })).status).toBe(200);
    const again = await review(b.id, { verdict: 'holds', outcome: 'b' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('BELIEF_SETTLED');
  });

  it('revised without revisedTo is 400', async () => {
    const b = await create({ statement: '要修正的判断' });
    const res = await review(b.id, { verdict: 'revised', outcome: '部分不对' });
    expect(res.status).toBe(400);
    expect((await t.call('GET', `/api/beliefs/${b.id}`)).body.belief.status).toBe('active');
  });

  it('revised with revisedTo creates a successor linked to the original', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'knowledge', title: '修正测试地图' })).body;
    const old = await create({ statement: '原来以为利率会降', confidence: '高', mapId: map.map.id, conditions: '若通胀回落' });
    const res = await review(old.id, { verdict: 'revised', outcome: '利率没降但通胀回落', revisedTo: '利率要等通胀回落后才会降', nextRecheckOn: '2031-01-01' });
    expect(res.status).toBe(200);
    expect(res.body.belief.status).toBe('revised');
    const nextId = res.body.belief.reviews[0].nextId;
    expect(nextId).toBeTruthy();
    expect(res.body.next).toMatchObject({
      id: nextId, statement: '利率要等通胀回落后才会降', status: 'active', previousId: old.id,
      confidence: '高', conditions: '若通胀回落', mapId: map.map.id, recheckOn: '2031-01-01',
    });
    expect(res.body.next.basis).toContain('原来以为利率会降');
  });

  it('the revised judgment history shows the original', async () => {
    const old = await create({ statement: '历史源头判断' });
    const res = await review(old.id, { verdict: 'revised', outcome: '有修正', revisedTo: '历史修正判断' });
    const successorId = res.body.next.id;
    const got = await t.call('GET', `/api/beliefs/${successorId}`);
    expect(got.status).toBe(200);
    expect(got.body.belief.id).toBe(successorId);
    expect(got.body.history.map((h: any) => h.id)).toContain(old.id);
    expect(got.body.history.find((h: any) => h.id === old.id).statement).toBe('历史源头判断');
  });

  it('empty outcome is 400', async () => {
    const b = await create({});
    expect((await review(b.id, { verdict: 'holds', outcome: '   ' })).status).toBe(400);
  });

  it('unknown id is 404', async () => {
    expect((await review('00000000-0000-4000-8000-000000000000', { verdict: 'holds', outcome: 'x' })).status).toBe(404);
  });
});

describe('DELETE /api/beliefs/:id', () => {
  it('removes the judgment so GET then returns 404', async () => {
    const b = await create({ statement: '要删除的判断' });
    expect((await t.call('DELETE', `/api/beliefs/${b.id}`)).status).toBe(200);
    expect((await t.call('GET', `/api/beliefs/${b.id}`)).status).toBe(404);
  });

  it('deleting a map sets the judgment mapId to null', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'knowledge', title: '将被删除的地图' })).body;
    const b = await create({ statement: '地图删除后保留的判断', mapId: map.map.id });
    expect((await t.call('DELETE', `/api/maps/${map.map.id}`)).status).toBe(200);
    const after = await t.call('GET', `/api/beliefs/${b.id}`);
    expect(after.status).toBe(200);
    expect(after.body.belief.mapId).toBeNull();
  });
});

describe('calibration', () => {
  it('counts settled judgments per confidence; holds are not settled', async () => {
    // A separate database so earlier judgments do not change the counts.
    const c = await setupTestApp({ prefix: 'sunos_beliefs_cal' });
    try {
      const mk = async (statement: string, confidence: '高' | '中' | '低') => (await c.call('POST', '/api/beliefs', { statement, confidence })).body;
      const right = await mk('高置信会对', '高');
      const wrong = await mk('高置信会错', '高');
      const held = await mk('高置信仍成立', '高');
      const mid = await mk('中置信会对', '中');
      expect((await c.call('POST', `/api/beliefs/${right.id}/review`, { verdict: 'confirmed', outcome: 'ok' })).status).toBe(200);
      expect((await c.call('POST', `/api/beliefs/${wrong.id}/review`, { verdict: 'refuted', outcome: 'no' })).status).toBe(200);
      expect((await c.call('POST', `/api/beliefs/${held.id}/review`, { verdict: 'holds', outcome: 'still' })).status).toBe(200);
      expect((await c.call('POST', `/api/beliefs/${mid.id}/review`, { verdict: 'confirmed', outcome: 'ok' })).status).toBe(200);

      const body = (await c.call('GET', '/api/beliefs')).body;
      const high = body.calibration.find((r: any) => r.confidence === '高');
      expect(high).toMatchObject({ settled: 2, right: 1, wrong: 1, hitRate: 0.5 });
      const medium = body.calibration.find((r: any) => r.confidence === '中');
      expect(medium).toMatchObject({ settled: 1, right: 1, wrong: 0, hitRate: 1 });
      const low = body.calibration.find((r: any) => r.confidence === '低');
      expect(low).toMatchObject({ settled: 0, hitRate: null });
    } finally {
      await c.close();
    }
  }, 120_000);
});

describe('backup coverage', () => {
  it('the backup table list includes beliefs', async () => {
    const { BACKUP_TABLES, BACKUP_EXCLUDED } = await import('../../apps/server/src/routes/backup.js');
    expect(BACKUP_TABLES).toContain('beliefs');
    expect(BACKUP_EXCLUDED).not.toContain('beliefs');
  });
});
