import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { taskValue } from '../../apps/server/src/routes/tasks.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 复利 / 维护 / 消耗: what a to-do builds up. The person's own choice wins; otherwise a code default for the clear cases.
// The value endpoint counts finished to-dos by kind; /api/growth summarises what the person's time has built up.

describe('taskValue (pure)', () => {
  it('the person’s own valid value wins, with auto false', () => {
    expect(taskValue({ map_id: null, kind: 'todo', meta: { value: 'compound' } })).toEqual({ value: 'compound', auto: false });
    expect(taskValue({ map_id: 'm1', kind: 'todo', meta: { value: 'maintain' } })).toEqual({ value: 'maintain', auto: false });
    expect(taskValue({ map_id: null, kind: 'habit', meta: { value: 'consume' } })).toEqual({ value: 'consume', auto: false });
  });

  it('no value with a map link defaults to compound, auto true', () => {
    expect(taskValue({ map_id: 'm1', kind: 'todo', meta: {} })).toEqual({ value: 'compound', auto: true });
  });

  it('no value on a habit defaults to compound, auto true', () => {
    expect(taskValue({ map_id: null, kind: 'habit', meta: {} })).toEqual({ value: 'compound', auto: true });
  });

  it('otherwise null with auto true', () => {
    expect(taskValue({ map_id: null, kind: 'todo', meta: {} })).toEqual({ value: null, auto: true });
    expect(taskValue({ map_id: null, kind: 'deadline', meta: {} })).toEqual({ value: null, auto: true });
  });

  it('an invalid meta.value is ignored and the default applies', () => {
    expect(taskValue({ map_id: null, kind: 'todo', meta: { value: 'bogus' } })).toEqual({ value: null, auto: true });
    expect(taskValue({ map_id: 'm1', kind: 'todo', meta: { value: 'bogus' } })).toEqual({ value: 'compound', auto: true });
    expect(taskValue({ map_id: null, kind: 'todo', meta: { value: null } })).toEqual({ value: null, auto: true });
  });
});

describe('task value API', () => {
  let t: TestApp;
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_task_value_api' }); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('a new to-do without a value shows the default (null, auto true)', async () => {
    const created = await t.call('POST', '/api/tasks', { title: '买菜' });
    expect(created.status).toBe(200);
    const id = created.body.id;
    const got = await t.call('GET', `/api/tasks/${id}`);
    expect(got.status).toBe(200);
    expect(got.body.valueKind).toBeNull();
    expect(got.body.valueAuto).toBe(true);
  });

  it('PATCH meta.value consume sets it, keeps other meta keys', async () => {
    const created = await t.call('POST', '/api/tasks', { title: '刷短视频', meta: { minutes: 30 } });
    const id = created.body.id;
    const patched = await t.call('PATCH', `/api/tasks/${id}`, { meta: { value: 'consume' } });
    expect(patched.status).toBe(200);
    expect(patched.body.valueKind).toBe('consume');
    expect(patched.body.valueAuto).toBe(false);
    expect(patched.body.meta.minutes).toBe(30);
    expect(patched.body.meta.value).toBe('consume');
  });

  it('PATCH meta.value null clears back to the default', async () => {
    const created = await t.call('POST', '/api/tasks', { title: '整理文件夹', meta: { value: 'maintain' } });
    const id = created.body.id;
    const cleared = await t.call('PATCH', `/api/tasks/${id}`, { meta: { value: null } });
    expect(cleared.status).toBe(200);
    expect(cleared.body.valueKind).toBeNull();
    expect(cleared.body.valueAuto).toBe(true);
  });

  it('PATCH meta.value bogus is rejected with 400', async () => {
    const created = await t.call('POST', '/api/tasks', { title: '随便一件事' });
    const res = await t.call('PATCH', `/api/tasks/${created.body.id}`, { meta: { value: 'bogus' } });
    expect(res.status).toBe(400);
  });
});

/** Inserts a finished (or open) task with an explicit completion time expressed as SQL. */
async function task(t: TestApp, title: string, opts: { kind?: string; mapId?: string | null; meta?: Record<string, unknown>; completedAtSql?: string; status?: string } = {}) {
  await t.db.query(
    `INSERT INTO tasks(title, kind, map_id, status, meta, completed_at) VALUES ($1, $2, $3, $4, $5::jsonb, ${opts.completedAtSql ?? 'now()'})`,
    [title, opts.kind ?? 'todo', opts.mapId ?? null, opts.status ?? 'done', JSON.stringify(opts.meta ?? {})],
  );
}

async function valueCounts(t: TestApp, query = '') {
  const res = await t.call('GET', `/api/tasks/value${query}`);
  expect(res.status).toBe(200);
  return res.body;
}

describe('GET /api/tasks/value', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await setupTestApp({ prefix: 'sunos_task_value_counts' });
    const map = (await t.db.query("INSERT INTO maps(kind, title) VALUES ('life', '健康') RETURNING id")).rows[0] as { id: string };
    await task(t, '完成地图待办', { mapId: map.id, completedAtSql: "now() - interval '1 day'" });
    await task(t, '坚持的习惯', { kind: 'habit', completedAtSql: "now() - interval '2 days'" });
    await task(t, '维护一下', { meta: { value: 'maintain' }, completedAtSql: "now() - interval '3 days'" });
    await task(t, '刷手机一小时', { meta: { value: 'consume' }, completedAtSql: "now() - interval '3 days'" });
    await task(t, '随手一件事', { completedAtSql: "now() - interval '4 days'" });
    // Outside the 7-day window: must not be counted.
    await task(t, '十天前的消耗', { meta: { value: 'consume' }, completedAtSql: "now() - interval '10 days'" });
    // Still open: must not be counted.
    await task(t, '未完成的待办', { mapId: map.id, status: 'todo', completedAtSql: 'NULL' });
  }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('counts done tasks completed in the window by kind, excluding older and open tasks', async () => {
    const body = await valueCounts(t, '?days=7');
    expect(body.days).toBe(7);
    expect(body.total).toBe(5);
    expect(body.counts).toEqual({ compound: 2, maintain: 1, consume: 1, unclassified: 1 });
  });

  it('no warning while consumption does not outweigh compounding', async () => {
    const body = await valueCounts(t, '?days=7');
    expect(body.warning).toBeNull();
  });

  it('warns when consumption outweighs compounding', async () => {
    await task(t, '又一次刷手机', { meta: { value: 'consume' }, completedAtSql: "now() - interval '1 day'" });
    const body = await valueCounts(t, '?days=7');
    expect(body.counts.consume).toBe(2);
    expect(body.counts.compound).toBe(2);
    expect(body.warning).toBeNull();
    await task(t, '再一次刷手机', { meta: { value: 'consume' }, completedAtSql: "now() - interval '1 day'" });
    const warned = await valueCounts(t, '?days=7');
    expect(warned.counts.consume).toBe(3);
    expect(typeof warned.warning).toBe('string');
    expect(warned.warning).toContain('消耗类（3）');
  });

  it('clamps days to the 1..90 range', async () => {
    const big = await valueCounts(t, '?days=500');
    expect(big.days).toBe(90);
    // The 10-day-old consume task is inside a 90 day window.
    expect(big.counts.consume).toBe(4);
  });
});

describe('GET /api/growth', () => {
  describe('on an empty database', () => {
    let t: TestApp;
    beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_growth_empty' }); }, 120_000);
    afterAll(async () => { await t?.close(); });

    it('reports zeros and no best streak', async () => {
      const res = await t.call('GET', '/api/growth');
      expect(res.status).toBe(200);
      expect(res.body.mastered).toBe(0);
      expect(res.body.rules).toBe(0);
      expect(res.body.analyses).toBe(0);
      expect(res.body.judgments.hitRate).toBeNull();
      expect(res.body.bestStreak).toBeNull();
    });
  });

  describe('with records', () => {
    let t: TestApp;
    beforeAll(async () => {
      t = await setupTestApp({ prefix: 'sunos_growth_records' });
      const know = (await t.db.query("INSERT INTO maps(kind, title) VALUES ('knowledge', '经济学') RETURNING id")).rows[0] as { id: string };
      const life = (await t.db.query("INSERT INTO maps(kind, title) VALUES ('life', '生活') RETURNING id")).rows[0] as { id: string };
      // Mastered: done non-root nodes of knowledge maps only.
      const root = (await t.db.query("INSERT INTO map_nodes(map_id, title, status) VALUES ($1, '根', 'done') RETURNING id", [know.id])).rows[0] as { id: string };
      await t.db.query("INSERT INTO map_nodes(map_id, parent_id, title, status) VALUES ($1, $2, '供给', 'done'), ($1, $2, '需求', 'done'), ($1, $2, '弹性', 'todo')", [know.id, root.id]);
      await t.db.query("INSERT INTO map_nodes(map_id, parent_id, title, status) VALUES ($1, $2, '生活节点', 'done')", [life.id, (await t.db.query("INSERT INTO map_nodes(map_id, title, status) VALUES ($1, '生活根', 'done') RETURNING id", [life.id])).rows[0].id]);

      // Rules: reflection entries with a lesson only.
      await t.db.query(`INSERT INTO journal_entries(kind, title, data) VALUES
        ('reflection', '复盘一', '{"lesson":"先看现金流"}'),
        ('reflection', '复盘二', '{}'),
        ('note', '笔记', '{"lesson":"不算"}')`);

      // Analyses: maps with firstPrinciples done, plus assistant chat messages carrying firstPrinciples.
      await t.db.query(`INSERT INTO maps(kind, title, meta) VALUES
        ('knowledge', '完成的分析', '{"firstPrinciples":{"status":"done"}}'),
        ('knowledge', '进行中的分析', '{"firstPrinciples":{"status":"running"}}')`);
      const conv = (await t.db.query("INSERT INTO conversations(title) VALUES ('对话') RETURNING id")).rows[0] as { id: string };
      await t.db.query(`INSERT INTO chat_messages(conversation_id, role, content, meta) VALUES
        ($1, 'assistant', '分析', '{"firstPrinciples":{"status":"done"}}'),
        ($1, 'user', '问题', '{"firstPrinciples":{"status":"done"}}'),
        ($1, 'assistant', '普通回答', '{}')`, [conv.id]);

      // Judgments: confirmed and refuted/revised count as settled, active does not.
      await t.db.query(`INSERT INTO beliefs(statement, status) VALUES
        ('判断一', 'confirmed'),
        ('判断二', 'refuted'),
        ('判断三', 'revised'),
        ('判断四', 'active')`);

      // Habits: best streak is the habit with the highest streak.
      await t.db.query(`INSERT INTO tasks(title, kind, status, meta) VALUES
        ('早起', 'habit', 'todo', '{"streak":3}'),
        ('跑步', 'habit', 'todo', '{"streak":7}'),
        ('读书', 'habit', 'todo', '{"streak":5}')`);
    }, 120_000);
    afterAll(async () => { await t?.close(); });

    it('mastered counts only done non-root nodes of knowledge maps', async () => {
      const res = await t.call('GET', '/api/growth');
      expect(res.body.mastered).toBe(2);
    });

    it('rules counts reflection entries that carry a lesson', async () => {
      const res = await t.call('GET', '/api/growth');
      expect(res.body.rules).toBe(1);
    });

    it('analyses counts done first-principles maps plus assistant chat messages with firstPrinciples', async () => {
      const res = await t.call('GET', '/api/growth');
      expect(res.body.analyses).toBe(2);
    });

    it('judgments: hit rate is confirmed over settled (refuted and revised settle, active does not)', async () => {
      const res = await t.call('GET', '/api/growth');
      expect(res.body.judgments.total).toBe(4);
      expect(res.body.judgments.settled).toBe(3);
      expect(res.body.judgments.hitRate).toBeCloseTo(1 / 3, 10);
    });

    it('bestStreak picks the habit with the highest streak', async () => {
      const res = await t.call('GET', '/api/growth');
      expect(res.body.bestStreak).toEqual({ days: 7, habit: '跑步' });
    });
  });
});
