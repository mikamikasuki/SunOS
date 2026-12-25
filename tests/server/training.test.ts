import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { BACKUP_TABLES } from '../../apps/server/src/routes/backup.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 孙学每日修炼: six daily items. Some are checked automatically from SunOS records (evidence), the rest by hand with a note.
// Each describe block gets its own isolated database so the evidence limits and streaks do not leak between groups.

const ITEM_IDS = ['info', 'mechanism', 'bias', 'asymmetric', 'compound', 'review'];

async function open(prefix: string): Promise<TestApp> {
  return setupTestApp({ prefix });
}

async function training(t: TestApp, query = '') {
  const res = await t.call('GET', `/api/training${query}`);
  expect(res.status).toBe(200);
  return res.body;
}

/** Evidence list for one item of today. */
async function todayItem(t: TestApp, id: string) {
  const body = await training(t);
  return body.today.items.find((i: any) => i.id === id);
}

async function insertMap(t: TestApp, kind: string, title: string, meta: Record<string, unknown> = {}): Promise<string> {
  const row = (await t.db.query('INSERT INTO maps(kind, title, meta) VALUES ($1, $2, $3::jsonb) RETURNING id', [kind, title, JSON.stringify(meta)])).rows[0] as { id: string };
  return row.id;
}

async function insertNode(t: TestApp, mapId: string, title: string, status: string, updatedAtSql: string) {
  const row = (await t.db.query(`INSERT INTO map_nodes(map_id, title, status, updated_at) VALUES ($1, $2, $3, ${updatedAtSql}) RETURNING id`, [mapId, title, status])).rows[0] as { id: string };
  return row.id;
}

async function insertBelief(t: TestApp, statement: string, reviews: unknown[]) {
  const row = (await t.db.query('INSERT INTO beliefs(statement, reviews) VALUES ($1, $2::jsonb) RETURNING id', [statement, JSON.stringify(reviews)])).rows[0] as { id: string };
  return row.id;
}

async function insertTask(t: TestApp, title: string, opts: { kind?: string; mapId?: string | null; status?: string; completedAtSql: string }) {
  await t.db.query(
    `INSERT INTO tasks(title, kind, map_id, status, completed_at) VALUES ($1, $2, $3, $4, ${opts.completedAtSql})`,
    [title, opts.kind ?? 'todo', opts.mapId ?? null, opts.status ?? 'done'],
  );
}

describe('GET /api/training on an empty database', () => {
  let t: TestApp;
  beforeAll(async () => { t = await open('sunos_training_empty'); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('lists the six items of today in order, none done', async () => {
    const body = await training(t);
    expect(body.today.day).toBe(today());
    expect(body.today.items.map((i: any) => i.id)).toEqual(ITEM_IDS);
    expect(body.today.items.every((i: any) => i.done === false && i.auto === false && i.evidence.length === 0 && i.note === '')).toBe(true);
    expect(body.today.done).toBe(0);
  });

  it('returns a seven day week ending today, with a streak of 0', async () => {
    const body = await training(t);
    expect(body.week.map((d: any) => d.day)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(today(), i - 6)));
    expect(body.week.at(-1).day).toBe(today());
    expect(body.week.every((d: any) => d.done === 0)).toBe(true);
    expect(body.streak).toBe(0);
  });

  it('reports the first item as most missed, since all six were missed 7 times', async () => {
    const body = await training(t);
    expect(body.mostMissed).toEqual({ id: 'info', label: expect.any(String), missed: 7 });
  });
});

describe('automatic evidence for today', () => {
  let t: TestApp;
  let knowledgeMap: string;
  let lifeMap: string;
  beforeAll(async () => {
    t = await open('sunos_training_evidence');
    knowledgeMap = await insertMap(t, 'knowledge', '训练知识地图');
    lifeMap = await insertMap(t, 'life', '训练生活地图');
  }, 120_000);
  afterAll(async () => { await t?.close(); });

  describe('mechanism', () => {
    it('counts a knowledge map node marked done today and links to its map', async () => {
      const nodeId = await insertNode(t, knowledgeMap, '今日学会的节点', 'done', 'now()');
      const item = await todayItem(t, 'mechanism');
      expect(item.done).toBe(true);
      expect(item.auto).toBe(true);
      const ev = item.evidence.find((e: any) => e.text.includes('今日学会的节点'));
      expect(ev).toBeDefined();
      expect(ev.text).toContain('训练知识地图');
      expect(ev.href).toBe(`/maps/${knowledgeMap}`);
      expect(nodeId).toBeTruthy();
    });

    it('does not count a node done yesterday, nor a done node on a life map', async () => {
      await insertNode(t, knowledgeMap, '昨天学会的节点', 'done', "now() - interval '1 day'");
      await insertNode(t, lifeMap, '生活地图的节点', 'done', 'now()');
      const item = await todayItem(t, 'mechanism');
      const texts = item.evidence.map((e: any) => e.text).join('\n');
      expect(texts).not.toContain('昨天学会的节点');
      expect(texts).not.toContain('生活地图的节点');
    });

    it('counts a map whose firstPrinciples is done with an ISO timestamp of now', async () => {
      const fpMap = await insertMap(t, 'knowledge', '今日第一性原理', { firstPrinciples: { status: 'done', at: new Date().toISOString() } });
      const item = await todayItem(t, 'mechanism');
      const ev = item.evidence.find((e: any) => e.text.includes('今日第一性原理'));
      expect(ev).toBeDefined();
      expect(ev.href).toBe(`/maps/${fpMap}`);
    });

    it('does not crash on an invalid firstPrinciples timestamp and does not count it', async () => {
      await insertMap(t, 'knowledge', '坏时间的第一性原理', { firstPrinciples: { status: 'done', at: 'garbage' } });
      const res = await t.call('GET', '/api/training');
      expect(res.status).toBe(200);
      const item = res.body.today.items.find((i: any) => i.id === 'mechanism');
      expect(item.evidence.map((e: any) => e.text).join('\n')).not.toContain('坏时间的第一性原理');
    });

    it('counts an assistant chat message that ran a first-principles analysis today', async () => {
      const conv = (await t.db.query("INSERT INTO conversations(title) VALUES ('训练对话') RETURNING id")).rows[0] as { id: string };
      await t.db.query(`INSERT INTO chat_messages(conversation_id, role, content, meta) VALUES ($1, 'assistant', '分析完成', '{"firstPrinciples": true}'::jsonb)`, [conv.id]);
      const item = await todayItem(t, 'mechanism');
      const ev = item.evidence.find((e: any) => e.text === '在对话里做了一次第一性原理分析');
      expect(ev).toBeDefined();
      expect(ev.href).toBe(`/chat?id=${conv.id}`);
    });
  });

  describe('bias', () => {
    it('counts a belief whose review is refuted today', async () => {
      await insertBelief(t, '今日被推翻的判断', [{ verdict: 'refuted', at: new Date().toISOString() }]);
      const item = await todayItem(t, 'bias');
      expect(item.done).toBe(true);
      expect(item.auto).toBe(true);
      const ev = item.evidence.find((e: any) => e.text.includes('今日被推翻的判断'));
      expect(ev).toBeDefined();
      expect(ev.text.startsWith('改了主意')).toBe(true);
      expect(ev.href).toBe('/beliefs?view=changed');
    });

    it('does not count a belief reviewed as holds for bias, but it does count for review', async () => {
      await insertBelief(t, '今日成立的判断', [{ verdict: 'holds', at: new Date().toISOString() }]);
      const bias = await todayItem(t, 'bias');
      expect(bias.evidence.map((e: any) => e.text).join('\n')).not.toContain('今日成立的判断');
      const review = await todayItem(t, 'review');
      expect(review.evidence.map((e: any) => e.text).join('\n')).toContain('今日成立的判断');
    });
  });

  describe('compound', () => {
    it('counts a done task completed today that belongs to a map', async () => {
      await insertTask(t, '今日完成的地图待办', { mapId: knowledgeMap, completedAtSql: 'now()' });
      const item = await todayItem(t, 'compound');
      expect(item.done).toBe(true);
      expect(item.auto).toBe(true);
      const ev = item.evidence.find((e: any) => e.text.includes('今日完成的地图待办'));
      expect(ev).toBeDefined();
      expect(ev.text).toContain('训练知识地图');
      expect(ev.href).toBe('/tasks?view=done');
    });

    it('counts a done habit completed today even without a map', async () => {
      await insertTask(t, '今日坚持的习惯', { kind: 'habit', completedAtSql: 'now()' });
      const item = await todayItem(t, 'compound');
      const ev = item.evidence.find((e: any) => e.text.includes('今日坚持的习惯'));
      expect(ev).toBeDefined();
      expect(ev.text).toContain('（习惯）');
    });

    it('does not count a plain done todo without a map, nor a mapped task completed yesterday', async () => {
      await insertTask(t, '普通待办没有地图', { completedAtSql: 'now()' });
      await insertTask(t, '昨天完成的地图待办', { mapId: knowledgeMap, completedAtSql: "now() - interval '1 day'" });
      const item = await todayItem(t, 'compound');
      const texts = item.evidence.map((e: any) => e.text).join('\n');
      expect(texts).not.toContain('普通待办没有地图');
      expect(texts).not.toContain('昨天完成的地图待办');
    });
  });

  describe('review', () => {
    it('counts a reflection journal entry dated today', async () => {
      await t.db.query("INSERT INTO journal_entries(entry_date, kind, title) VALUES ($1, 'reflection', '今日复盘')", [today()]);
      const item = await todayItem(t, 'review');
      expect(item.done).toBe(true);
      expect(item.auto).toBe(true);
      const ev = item.evidence.find((e: any) => e.text === '写了复盘「今日复盘」');
      expect(ev).toBeDefined();
      expect(ev.href).toBe('/journal');
    });

    it('does not count a non-reflection journal entry dated today', async () => {
      await t.db.query("INSERT INTO journal_entries(entry_date, kind, title) VALUES ($1, 'note', '普通日记')", [today()]);
      const item = await todayItem(t, 'review');
      expect(item.evidence.map((e: any) => e.text).join('\n')).not.toContain('普通日记');
    });
  });

  it('leaves info and asymmetric to manual checks only', async () => {
    const info = await todayItem(t, 'info');
    const asym = await todayItem(t, 'asymmetric');
    expect(info).toMatchObject({ auto: false, evidence: [] });
    expect(asym).toMatchObject({ auto: false, evidence: [] });
  });
});

describe('PUT /api/training/:day/:item', () => {
  let t: TestApp;
  beforeAll(async () => { t = await open('sunos_training_manual'); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('rejects checking an item without a note with TRAINING_NOTE', async () => {
    const res = await t.call('PUT', `/api/training/${today()}/info`, { done: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TRAINING_NOTE');
  });

  it('rejects a future day with TRAINING_FUTURE', async () => {
    const res = await t.call('PUT', `/api/training/${addDays(today(), 1)}/info`, { done: true, note: '提前勾选' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TRAINING_FUTURE');
  });

  it('rejects an unknown item with 400', async () => {
    const res = await t.call('PUT', `/api/training/${today()}/nonsense`, { done: true, note: 'x' });
    expect(res.status).toBe(400);
  });

  it('checks info with a note, which is stored as manual and returned', async () => {
    const res = await t.call('PUT', `/api/training/${today()}/info`, { done: true, note: '读了一篇关于利率的论文' });
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.id === 'info');
    expect(item).toMatchObject({ done: true, auto: false, note: '读了一篇关于利率的论文' });
    expect(res.body.done).toBe(1);
  });

  it('keeps the first item checked when a second item is checked', async () => {
    const res = await t.call('PUT', `/api/training/${today()}/mechanism`, { done: true, note: '理解了复利的机制' });
    expect(res.status).toBe(200);
    const info = res.body.items.find((i: any) => i.id === 'info');
    const mech = res.body.items.find((i: any) => i.id === 'mechanism');
    expect(info).toMatchObject({ done: true, note: '读了一篇关于利率的论文' });
    expect(mech).toMatchObject({ done: true, note: '理解了复利的机制' });
    expect(res.body.done).toBe(2);
  });

  it('unchecking sets done to false and clears the note shown', async () => {
    const res = await t.call('PUT', `/api/training/${today()}/info`, { done: false });
    expect(res.status).toBe(200);
    const info = res.body.items.find((i: any) => i.id === 'info');
    expect(info).toMatchObject({ done: false, auto: false, note: '' });
    const mech = res.body.items.find((i: any) => i.id === 'mechanism');
    expect(mech.done).toBe(true);
    expect(res.body.done).toBe(1);
  });
});

describe('streak', () => {
  let t: TestApp;
  beforeAll(async () => { t = await open('sunos_training_streak'); }, 120_000);
  afterAll(async () => { await t?.close(); });

  const check = (day: string, item: string) => t.call('PUT', `/api/training/${day}/${item}`, { done: true, note: '做了' });

  it('counts consecutive days ending today with at least one item done', async () => {
    expect((await check(today(), 'info')).status).toBe(200);
    expect((await check(addDays(today(), -1), 'bias')).status).toBe(200);
    const body = await training(t);
    expect(body.streak).toBe(2);
    expect(body.week.at(-1)).toMatchObject({ day: today(), done: 1 });
  });

  it('a gap breaks the streak, so an older check does not extend it', async () => {
    // Day -2 stays empty, so the older check on day -3 is not part of the streak.
    expect((await check(addDays(today(), -3), 'review')).status).toBe(200);
    const body = await training(t);
    expect(body.streak).toBe(2);
  });
});

describe('mostMissed threshold', () => {
  let t: TestApp;
  beforeAll(async () => { t = await open('sunos_training_missed'); }, 120_000);
  afterAll(async () => { await t?.close(); });

  it('is null when every item was done on every day of the week', async () => {
    for (let i = -6; i <= 0; i++) {
      const day = addDays(today(), i);
      for (const item of ITEM_IDS) {
        const res = await t.call('PUT', `/api/training/${day}/${item}`, { done: true, note: '每天都做' });
        expect(res.status).toBe(200);
      }
    }
    const body = await training(t);
    expect(body.streak).toBe(7);
    expect(body.mostMissed).toBeNull();
  });
});

describe('backup', () => {
  it('training_days is included in the backup tables', () => {
    expect(BACKUP_TABLES).toContain('training_days');
  });
});
