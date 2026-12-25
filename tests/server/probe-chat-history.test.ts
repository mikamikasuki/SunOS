import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Probe: chat conversation history (list order, paging, title, delete, persistence, map scoping, limits, last turn).
// The model is stubbed with vi.spyOn; no real model calls. Failing assertions here point at real app bugs.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_probe_chat_history' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const stubReply = (reply: string, extra: Record<string, unknown> = {}) => vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => ({
  text: '',
  json: { reply, proposals: [], lookups: [], followups: ['按类别看看花销分布'], ...extra },
  usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
  model: { providerId: 'fake', model: 'm', effort: null },
  durationMs: 1,
}) as any);

/** Creates a conversation (optionally with a context) and sends one question with the model stubbed to reply. */
async function exchange(reply: string, question: string, context?: Record<string, unknown>, conversationId?: string) {
  const spy = stubReply(reply);
  try {
    const id = conversationId ?? (await t.call('POST', '/api/chat/conversations', context ? { context } : {})).body.id;
    const sent = await t.call('POST', `/api/chat/conversations/${id}/messages`, { content: question, execution: 'review' });
    expect(sent.status).toBe(200);
    return { conversationId: id as string, sent: sent.body, userId: sent.body.user.id as string, assistantId: sent.body.assistant.id as string };
  } finally {
    spy.mockRestore();
  }
}

async function listAll(query = '') {
  const items: any[] = [];
  const cursors: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 100; guard++) {
    const qs = [query, cursor ? `cursor=${encodeURIComponent(cursor)}` : ''].filter(Boolean).join('&');
    const res = await t.call('GET', `/api/chat/conversations${qs ? `?${qs}` : ''}`);
    expect(res.status).toBe(200);
    items.push(...res.body.items);
    if (!res.body.nextCursor) return { items, pages: guard + 1, cursors };
    cursors.push(res.body.nextCursor);
    cursor = res.body.nextCursor;
  }
  throw new Error('pagination did not terminate within 100 pages');
}

describe('chat history probes', () => {
  it('1. list is ordered by most recent activity: a message to an older conversation moves it to the top', async () => {
    const a = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    const b = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    // B was created last, so it is first before anything is sent.
    let list = await t.call('GET', '/api/chat/conversations');
    expect(list.body.items.slice(0, 2).map((c: any) => c.id)).toEqual([b, a]);

    await exchange('收到。', '记一下这个想法', undefined, a);
    list = await t.call('GET', '/api/chat/conversations');
    expect(list.body.items[0].id).toBe(a);
    expect(list.body.items[1].id).toBe(b);
  });

  it('2. cursor pagination over 120 conversations (some sharing timestamps): every id exactly once, no skips, terminates', async () => {
    // The page size is 50, so 45 conversations would not paginate at all; 120 gives three pages.
    for (let i = 0; i < 120; i++) await t.call('POST', '/api/chat/conversations', { title: `probe ${i}` });
    // Make groups of 5 share an identical updated_at so the tie-break on id is exercised.
    await t.db.query(`UPDATE conversations c SET updated_at = timestamptz '2026-01-01 00:00:00+00' - (n.g * interval '1 minute')
      FROM (SELECT id, (row_number() OVER (ORDER BY id) / 5)::int AS g FROM conversations) n WHERE c.id = n.id`);
    const { rows: dbRows } = await t.db.query('SELECT id FROM conversations ORDER BY updated_at DESC, id DESC');
    const expected = dbRows.map((r: any) => r.id as string);
    expect(expected.length).toBeGreaterThanOrEqual(120);

    const walked = await listAll();
    const ids = walked.items.map((c: any) => c.id);
    expect(new Set(ids).size).toBe(ids.length); // no duplicates
    expect(ids.length).toBe(expected.length); // none skipped
    expect(ids).toEqual(expected);
    expect(walked.pages).toBe(Math.ceil(expected.length / 50) + (expected.length % 50 === 0 ? 1 : 0));
  });

  it('3. the title is set from the first question; a very long first message gives a bounded title', async () => {
    const short = await exchange('好的。', '帮我看看这周的花销');
    const shortConv = await t.call('GET', `/api/chat/conversations/${short.conversationId}`);
    expect(shortConv.body.title).toBe('帮我看看这周的花销');

    const long = '这是一个很长很长的问题'.repeat(40);
    const longRes = await exchange('好的。', long);
    const longConv = await t.call('GET', `/api/chat/conversations/${longRes.conversationId}`);
    expect(longConv.body.title).not.toBe('新对话');
    expect(longConv.body.title.length).toBeLessThanOrEqual(40);
    expect(long.startsWith(longConv.body.title)).toBe(true);
  });

  it('4. DELETE removes the conversation from the list, GET returns 404, and its messages are gone', async () => {
    const { conversationId, userId, assistantId } = await exchange('好的。', '要删除的对话');
    const before = await t.call('GET', '/api/chat/conversations');
    expect(before.body.items.map((c: any) => c.id)).toContain(conversationId);

    const del = await t.call('DELETE', `/api/chat/conversations/${conversationId}`);
    expect(del.status).toBe(200);

    const after = await t.call('GET', '/api/chat/conversations');
    expect(after.body.items.map((c: any) => c.id)).not.toContain(conversationId);
    const again = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    expect(again.status).toBe(404);
    const { rows } = await t.db.query('SELECT id FROM chat_messages WHERE conversation_id=$1 OR id = ANY($2::uuid[])', [conversationId, [userId, assistantId]]);
    expect(rows).toHaveLength(0);
    const msgGet = await t.call('GET', `/api/chat/messages/${assistantId}`);
    expect(msgGet.status).toBe(404);
  });

  it('5. assistant message returned right after sending equals what GET returns later (incl. followups, feedback)', async () => {
    const { conversationId, sent, assistantId } = await exchange('房租是 3000 元。', '上个月房租多少');
    const conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    const fromGet = conv.body.messages.find((m: any) => m.id === assistantId);
    expect(fromGet).toEqual(sent.assistant);

    const rated = await t.call('POST', `/api/chat/messages/${assistantId}/feedback`, { rating: 'up' });
    expect(rated.status).toBe(200);
    const later = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    const laterMsg = later.body.messages.find((m: any) => m.id === assistantId);
    expect(laterMsg.feedback).toMatchObject({ rating: 'up' });
    expect(laterMsg.content).toBe(sent.assistant.content);
    expect(laterMsg.createdAt).toBe(sent.assistant.createdAt);
  });

  it('6. map-context conversations are filtered by mapId, do not mix with others, and survive the map being deleted', async () => {
    const mapA = (await t.call('POST', '/api/maps', { kind: 'mind', title: '探针地图A' })).body;
    const mapB = (await t.call('POST', '/api/maps', { kind: 'mind', title: '探针地图B' })).body;
    const mapAId = mapA.id ?? mapA.map?.id;
    const mapBId = mapB.id ?? mapB.map?.id;
    expect(mapAId).toBeTruthy();
    const inA = await exchange('好。', '地图A里的问题', { mapId: mapAId });
    const inB = await exchange('好。', '地图B里的问题', { mapId: mapBId });
    const plain = await exchange('好。', '没有地图的问题');

    const filteredA = await listAll(`mapId=${mapAId}`);
    const idsA = filteredA.items.map((c: any) => c.id);
    expect(idsA).toContain(inA.conversationId);
    expect(idsA).not.toContain(inB.conversationId);
    expect(idsA).not.toContain(plain.conversationId);
    expect(filteredA.items.every((c: any) => c.context.mapId === mapAId)).toBe(true);

    const del = await t.call('DELETE', `/api/maps/${mapAId}`);
    expect(del.status).toBe(200);

    const unfiltered = await t.call('GET', '/api/chat/conversations');
    expect(unfiltered.status).toBe(200);
    const open = await t.call('GET', `/api/chat/conversations/${inA.conversationId}`);
    expect(open.status).toBe(200);
    expect(open.body.messages.length).toBe(2);
    const filteredAfter = await t.call('GET', `/api/chat/conversations?mapId=${mapAId}`);
    expect(filteredAfter.status).toBe(200);
  });

  it('7. a message of exactly 8000 chars is accepted; 8001 is rejected with 400 and says which field', async () => {
    const spy = stubReply('好。');
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body.id;
      const ok = await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: 'a'.repeat(8000), execution: 'review' });
      expect(ok.status).toBe(200);
      const tooLong = await t.call('POST', `/api/chat/conversations/${conv}/messages`, { content: 'a'.repeat(8001), execution: 'review' });
      expect(tooLong.status).toBe(400);
      expect(tooLong.body.error?.code).toBe('VALIDATION_ERROR');
      expect(tooLong.body.error?.fields?.some((f: any) => f.path === 'content')).toBe(true);
      const conversation = await t.call('GET', `/api/chat/conversations/${conv}`);
      expect(conversation.body.messages.filter((m: any) => m.role === 'user')).toHaveLength(1);
    } finally { spy.mockRestore(); }
  });

  it('8. sending to a deleted conversation returns 404, not 500', async () => {
    const id = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    expect((await t.call('DELETE', `/api/chat/conversations/${id}`)).status).toBe(200);
    const spy = stubReply('好。');
    try {
      const res = await t.call('POST', `/api/chat/conversations/${id}/messages`, { content: '删了以后还能发吗', execution: 'review' });
      expect(res.status).toBe(404);
    } finally { spy.mockRestore(); }
  });

  it('9. last-turn on an empty conversation is 409 NO_LAST_TURN; afterwards list preview and order are sensible', async () => {
    const empty = (await t.call('POST', '/api/chat/conversations', {})).body.id;
    const none = await t.call('DELETE', `/api/chat/conversations/${empty}/last-turn`);
    expect(none.status).toBe(409);
    expect(none.body.error?.code ?? none.body.code).toBe('NO_LAST_TURN');

    const first = await exchange('第一条回答。', '第一个问题');
    const second = await exchange('第二条回答。', '第二个问题', undefined, first.conversationId);
    let list = await t.call('GET', '/api/chat/conversations');
    const item = list.body.items.find((c: any) => c.id === first.conversationId);
    expect(item.last).toBe('第二条回答。');

    const taken = await t.call('DELETE', `/api/chat/conversations/${first.conversationId}/last-turn`);
    expect(taken.status).toBe(200);
    expect(taken.body).toEqual({ content: '第二个问题' });
    list = await t.call('GET', '/api/chat/conversations');
    const after = list.body.items.find((c: any) => c.id === first.conversationId);
    expect(after.last).toBe('第一条回答。');
    expect(list.body.items.findIndex((c: any) => c.id === first.conversationId)).toBeLessThan(list.body.items.findIndex((c: any) => c.id === empty));
    expect(second.assistantId).toBeTruthy();
  });

  it('10a. the list preview of a conversation whose messages were all taken back is empty, not stale', async () => {
    const { conversationId } = await exchange('只有一轮。', '唯一的问题');
    expect((await t.call('DELETE', `/api/chat/conversations/${conversationId}/last-turn`)).status).toBe(200);
    const list = await t.call('GET', '/api/chat/conversations');
    expect(list.body.items.find((c: any) => c.id === conversationId).last).toBe('');
  });
});
