import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// PUT /api/brief/:id/items/:index/useful (apps/server/src/routes/brief.ts) and the 'info' evidence it feeds in
// GET /api/training (trainingEvidence in apps/server/src/routes/training.ts). No model calls: the brief is inserted directly.

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

// Each describe block gets its own isolated database so evidence limits and item state do not leak between groups.
let t: TestApp;

async function insertBrief(items: unknown[] = defaultItems()): Promise<string> {
  const row = (await t.db.query(
    `INSERT INTO daily_briefs(status, stage, items, stats, finished_at) VALUES ('done', 'done', $1::jsonb, '{}'::jsonb, now()) RETURNING id`,
    [JSON.stringify(items)],
  )).rows[0] as { id: string };
  return row.id;
}

function defaultItems() {
  return [
    { headline: '第一条新闻', kind: 'news', category: 'tech' },
    { headline: '第二条新闻', kind: 'news', category: 'markets' },
    { headline: '第三条新闻', kind: 'paper', category: 'science' },
  ];
}

async function getBrief(id: string) {
  const res = await t.call('GET', `/api/brief/${id}`);
  expect(res.status).toBe(200);
  return res.body;
}

async function training(day?: string) {
  const res = await t.call('GET', day ? `/api/training?day=${day}` : '/api/training');
  expect(res.status).toBe(200);
  return res.body;
}

function infoItem(body: any) {
  return body.today.items.find((i: any) => i.id === 'info');
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

describe('PUT /api/brief/:id/items/:index/useful', () => {
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_brief_useful' }); });
  afterAll(async () => { await t?.close(); });

  it('marks index 1 useful with a timestamp and default empty note, leaves other items alone, and persists', async () => {
    const id = await insertBrief();
    const before = await getBrief(id);
    const res = await t.call('PUT', `/api/brief/${id}/items/1/useful`, { useful: true });
    expect(res.status).toBe(200);
    const item = res.body.items[1];
    expect(item.useful).toBeDefined();
    expect(item.useful.at).toMatch(ISO_RE);
    expect(item.useful.note).toBe('');
    expect(res.body.items[0]).toEqual(before.items[0]);
    expect(res.body.items[2]).toEqual(before.items[2]);
    expect(res.body.items[0].useful).toBeUndefined();
    expect(res.body.items[2].useful).toBeUndefined();

    const again = await getBrief(id);
    expect(again.items[1].useful.at).toBe(item.useful.at);
    expect(again.items[1].headline).toBe('第二条新闻');
  });

  it('keeps the given note', async () => {
    const id = await insertBrief();
    const res = await t.call('PUT', `/api/brief/${id}/items/0/useful`, { useful: true, note: '这个数据很关键' });
    expect(res.status).toBe(200);
    expect(res.body.items[0].useful.note).toBe('这个数据很关键');
    expect((await getBrief(id)).items[0].useful.note).toBe('这个数据很关键');
  });

  it('useful false clears the marker and removes the useful key', async () => {
    const id = await insertBrief();
    await t.call('PUT', `/api/brief/${id}/items/1/useful`, { useful: true, note: 'x' });
    const res = await t.call('PUT', `/api/brief/${id}/items/1/useful`, { useful: false });
    expect(res.status).toBe(200);
    expect(Object.prototype.hasOwnProperty.call(res.body.items[1], 'useful')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call((await getBrief(id)).items[1], 'useful')).toBe(false);
  });

  it('rejects an unknown brief id with 404', async () => {
    const res = await t.call('PUT', '/api/brief/00000000-0000-4000-8000-000000000000/items/0/useful', { useful: true });
    expect(res.status).toBe(404);
  });

  it('rejects an out-of-range index (5) with 404', async () => {
    const id = await insertBrief();
    const res = await t.call('PUT', `/api/brief/${id}/items/5/useful`, { useful: true });
    expect(res.status).toBe(404);
  });

  it('rejects a negative index with 400', async () => {
    const id = await insertBrief();
    const res = await t.call('PUT', `/api/brief/${id}/items/-1/useful`, { useful: true });
    expect(res.status).toBe(400);
  });

  it('rejects an index above 200 with 400', async () => {
    const id = await insertBrief();
    const res = await t.call('PUT', `/api/brief/${id}/items/201/useful`, { useful: true });
    expect(res.status).toBe(400);
  });

  it('rejects a non-uuid id with 400', async () => {
    const res = await t.call('PUT', '/api/brief/not-a-uuid/items/0/useful', { useful: true });
    expect(res.status).toBe(400);
  });

  it('rejects a body missing useful with 400', async () => {
    const id = await insertBrief();
    const res = await t.call('PUT', `/api/brief/${id}/items/0/useful`, { note: 'no flag' });
    expect(res.status).toBe(400);
  });

  it('rejects a note over 300 characters with 400', async () => {
    const id = await insertBrief();
    const res = await t.call('PUT', `/api/brief/${id}/items/0/useful`, { useful: true, note: 'a'.repeat(301) });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/training info evidence from brief items', () => {
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_brief_training' }); });
  afterAll(async () => { await t?.close(); });

  it('counts a useful-marked item today as done with auto evidence linking to the brief', async () => {
    const id = await insertBrief();
    const put = await t.call('PUT', `/api/brief/${id}/items/0/useful`, { useful: true });
    expect(put.status).toBe(200);

    const info = infoItem(await training());
    expect(info.done).toBe(true);
    expect(info.auto).toBe(true);
    expect(info.evidence.length).toBeGreaterThan(0);
    const ev = info.evidence[0];
    expect(ev.text).toContain('第一条新闻');
    expect(ev.href).toBe('/maps/brief');
  });

  it('does not count an item whose useful.at is yesterday or older', async () => {
    const items = defaultItems().map((it, i) => (i === 0 ? { ...it, headline: '旧的有用条目', useful: { at: daysAgoIso(3), note: '' } } : it));
    await insertBrief(items);
    const info = infoItem(await training());
    const texts = info.evidence.map((e: any) => e.text).join('\n');
    expect(texts).not.toContain('旧的有用条目');
  });

  it('a malformed useful.at does not crash the endpoint and is ignored', async () => {
    const id = await insertBrief(defaultItems().map((it, i) => (i === 2 ? { ...it, headline: '坏时间条目', useful: { at: 'garbage', note: '' } } : it)));
    const res = await t.call('GET', '/api/training');
    expect(res.status).toBe(200);
    const info = infoItem(res.body);
    expect(info.evidence.map((e: any) => e.text).join('\n')).not.toContain('坏时间条目');
    expect(id).toBeTruthy();
  });
});

describe('concurrent marking', () => {
  beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_brief_concurrent' }); });
  afterAll(async () => { await t?.close(); });

  it('two simultaneous PUTs on different indexes of one brief both persist', async () => {
    const id = await insertBrief();
    const [a, b] = await Promise.all([
      t.call('PUT', `/api/brief/${id}/items/0/useful`, { useful: true, note: 'A' }),
      t.call('PUT', `/api/brief/${id}/items/2/useful`, { useful: true, note: 'B' }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const final = await getBrief(id);
    expect(final.items[0].useful.note).toBe('A');
    expect(final.items[2].useful.note).toBe('B');
    expect(final.items[1].useful).toBeUndefined();
  });
});
