import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// GET /api/search: conversations (title or any message) and inbox items (title or body). The model is stubbed; no real calls.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_search_history' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

/** Creates a conversation with an optional title and sends one message through the real route, with the model stubbed. */
async function conversationWith(content: string, title?: string): Promise<string> {
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => ({ text: '', json: { reply: '好的', proposals: [], lookups: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 }) as any);
  try {
    const conv = (await t.call('POST', '/api/chat/conversations', title ? { title } : {})).body;
    const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content, execution: 'review' });
    expect(sent.status).toBe(200);
    return conv.id as string;
  } finally {
    spy.mockRestore();
  }
}

const search = (q: string) => t.call('GET', `/api/search?q=${encodeURIComponent(q)}`);

describe('GET /api/search conversations', () => {
  it('returns a conversation whose only match is a message, with a chat href and the matching text in the subtitle', async () => {
    const id = await conversationWith('晚上想做一道番茄炒蛋，有什么简单的做法？', '晚饭想法');
    const res = await search('番茄炒蛋');
    expect(res.status).toBe(200);
    const hit = res.body.items.find((i: any) => i.type === 'conversation' && i.id === id);
    expect(hit).toBeDefined();
    expect(hit.href).toBe(`/chat?id=${id}`);
    expect(hit.subtitle).toContain('番茄炒蛋');
  });

  it('returns a conversation whose title matches', async () => {
    const id = await conversationWith('随便聊聊', 'Lap测试标题匹配');
    const res = await search('Lap测试标题匹配');
    const hit = res.body.items.find((i: any) => i.type === 'conversation' && i.id === id);
    expect(hit).toBeDefined();
    expect(hit.title).toBe('Lap测试标题匹配');
    expect(hit.href).toBe(`/chat?id=${id}`);
    expect(typeof hit.subtitle).toBe('string');
  });

  // No public route creates inbox items (only workflow runs and the engine's own notices do), and the suite must not
  // insert rows directly, so this case cannot seed its data yet. Enable it once an inbox fixture route exists.
  it('returns an inbox item whose body matches with an inbox href, and not one that does not match', async () => {
    // Inbox items are written by workflow runs; the test database gets them directly.
    const { rows: [hitRow] } = await t.db.query("INSERT INTO inbox_items(title, body, source) VALUES ('周报已生成', '正文里有收件箱测试词', 'test') RETURNING id");
    const { rows: [missRow] } = await t.db.query("INSERT INTO inbox_items(title, body, source) VALUES ('另一条', '完全无关的正文', 'test') RETURNING id");
    const res = await search('收件箱测试词');
    const inbox = res.body.items.filter((i: any) => i.type === 'inbox');
    expect(inbox.map((i: any) => i.id)).toEqual([hitRow.id]);
    expect(inbox[0].title).toBe('周报已生成');
    expect(inbox[0].subtitle).toBe('收件箱');
    expect(inbox[0].href).toBe(`/inbox?id=${hitRow.id}`);
    expect(inbox.map((i: any) => i.id)).not.toContain(missRow.id);
  });

  it('returns at most 5 matching conversations, the 5 most recently updated', async () => {
    const term = 'Lap测试七条';
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      ids.push(await conversationWith(`第${i}次提到${term}`));
    }
    const res = await search(term);
    const conversations = res.body.items.filter((i: any) => i.type === 'conversation');
    expect(conversations).toHaveLength(5);
    // Newest activity first: the last five created (sent in order) are the most recent.
    expect(conversations.map((c: any) => c.id)).toEqual([ids[7], ids[6], ids[5], ids[4], ids[3]]);
  });

  it("q='%' does not match a conversation titled 'abc' (wildcard is literal), and q='' returns no items", async () => {
    const id = await conversationWith('普通内容', 'abc');
    const pct = await search('%');
    expect(pct.status).toBe(200);
    expect(pct.body.items.filter((i: any) => i.type === 'conversation' && i.id === id)).toEqual([]);
    expect(pct.body.items.find((i: any) => i.title === 'abc')).toBeUndefined();
    expect((await search('')).body).toEqual({ items: [] });
  });
});

describe('GET /api/search existing result types', () => {
  it('still returns map and journal results for a matching term', async () => {
    const term = 'Lap测试地图日记';
    const map = await t.call('POST', '/api/maps', { kind: 'mind', title: `${term}地图` });
    expect(map.status).toBe(200);
    const journal = await t.call('POST', '/api/journal', { body: `今天的${term}记录` });
    expect(journal.status).toBe(200);
    const res = await search(term);
    const types = res.body.items.map((i: any) => i.type);
    expect(types).toEqual(expect.arrayContaining(['map', 'journal']));
    const mapHit = res.body.items.find((i: any) => i.type === 'map');
    expect(mapHit.title).toBe(`${term}地图`);
    expect(mapHit.href).toBe(`/maps/${mapHit.id}`);
  });
});
