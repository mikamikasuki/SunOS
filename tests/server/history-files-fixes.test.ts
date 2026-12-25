import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Recent fixes: conversation rename and search, message and title limits, inbox delete, and Apple export upload checks. The model is stubbed; no real calls.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_history_files' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

/** Starts a conversation and sends one question with the model stubbed to return the given reply; review mode, so nothing auto-applies. */
async function exchange(reply: string, proposals: any[] = [], question = '这周的花销怎么样') {
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => ({ text: '', json: { reply, proposals, lookups: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 }) as any);
  try {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: question, execution: 'review' });
    expect(sent.status).toBe(200);
    return { conversationId: conv.id as string, userId: sent.body.user.id as string, assistantId: sent.body.assistant.id as string, sent: sent.body };
  } finally {
    spy.mockRestore();
  }
}

/** Inserts a conversation directly, with a given title, updated_at order and optional messages. */
async function insertConversation(title: string, messages: string[] = []): Promise<string> {
  const row = await t.db.query("INSERT INTO conversations(title,context) VALUES ($1,'{}'::jsonb) RETURNING id", [title]);
  const id = row.rows[0].id as string;
  for (const content of messages) {
    await t.db.query("INSERT INTO chat_messages(conversation_id,role,content) VALUES ($1,'user',$2)", [id, content]);
  }
  return id;
}

describe('conversation rename', () => {
  it('PATCH trims the title, GET shows it, and the list position does not change', async () => {
    const oldest = (await t.call('POST', '/api/chat/conversations', {})).body;
    const middle = (await t.call('POST', '/api/chat/conversations', {})).body;
    const newest = (await t.call('POST', '/api/chat/conversations', {})).body;

    const renamed = await t.call('PATCH', `/api/chat/conversations/${oldest.id}`, { title: '  新名字  ' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toEqual({ id: oldest.id, title: '新名字' });

    const conv = await t.call('GET', `/api/chat/conversations/${oldest.id}`);
    expect(conv.body.title).toBe('新名字');

    const list = await t.call('GET', '/api/chat/conversations');
    const ids = list.body.items.map((c: any) => c.id);
    expect(ids.indexOf(oldest.id)).toBe(ids.length - 1);
    expect(ids.indexOf(newest.id)).toBeLessThan(ids.indexOf(middle.id));
    expect(list.body.items.find((c: any) => c.id === oldest.id).title).toBe('新名字');
  });

  it('rejects an empty title, a title over 80 characters, and an unknown id', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;

    const empty = await t.call('PATCH', `/api/chat/conversations/${conv.id}`, { title: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.body.error.message).toBe('标题不能为空');

    const tooLong = await t.call('PATCH', `/api/chat/conversations/${conv.id}`, { title: '字'.repeat(81) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.message).toBe('标题最多 80 个字');

    const unknown = await t.call('PATCH', '/api/chat/conversations/00000000-0000-4000-8000-000000000000', { title: '不存在' });
    expect(unknown.status).toBe(404);
  });

  it('a renamed conversation keeps its title when another message is sent', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const renamed = await t.call('PATCH', `/api/chat/conversations/${conv.id}`, { title: '手动标题' });
    expect(renamed.status).toBe(200);

    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => ({ text: '', json: { reply: '好的', proposals: [], lookups: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 }) as any);
    try {
      const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '这是一个很长的自动标题来源问题', execution: 'review' });
      expect(sent.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    const after = await t.call('GET', `/api/chat/conversations/${conv.id}`);
    expect(after.body.title).toBe('手动标题');
  });
});

describe('conversation search', () => {
  it('matches titles and message text, is case-insensitive for latin text, and leaves out the rest', async () => {
    const byTitle = await insertConversation('Budget Review 预算');
    const byMessage = await insertConversation('无关标题', ['下个月的 Travel 计划']);
    const neither = await insertConversation('别的话题', ['完全不同的内容']);

    const res = await t.call('GET', '/api/chat/conversations?q=budget');
    expect(res.status).toBe(200);
    const ids = res.body.items.map((c: any) => c.id);
    expect(ids).toContain(byTitle);
    expect(ids).not.toContain(neither);

    const msg = await t.call('GET', '/api/chat/conversations?q=travel');
    const msgIds = msg.body.items.map((c: any) => c.id);
    expect(msgIds).toContain(byMessage);
    expect(msgIds).not.toContain(neither);
  });

  it("treats '%' and '_' in the query literally", async () => {
    const percent = await insertConversation('100%完成');
    const plain = await insertConversation('abc');

    const found = await t.call('GET', '/api/chat/conversations?q=' + encodeURIComponent('%完'));
    const foundIds = found.body.items.map((c: any) => c.id);
    expect(foundIds).toContain(percent);

    const onlyPercent = await t.call('GET', '/api/chat/conversations?q=' + encodeURIComponent('%'));
    const onlyIds = onlyPercent.body.items.map((c: any) => c.id);
    expect(onlyIds).not.toContain(plain);
    expect(onlyIds).toContain(percent);

    const underscore = await insertConversation('a_b');
    const underRes = await t.call('GET', '/api/chat/conversations?q=' + encodeURIComponent('a_b'));
    const underIds = underRes.body.items.map((c: any) => c.id);
    expect(underIds).toContain(underscore);
    expect(underIds).not.toContain(plain);
  });

  it('cursor paging over 55 matches returns each match exactly once', async () => {
    const tag = `分页检索${Date.now()}`;
    const ids: string[] = [];
    for (let i = 0; i < 55; i++) ids.push(await insertConversation(`${tag} 第${i}项`));

    const first = await t.call('GET', `/api/chat/conversations?q=${encodeURIComponent(tag)}`);
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(50);
    expect(typeof first.body.nextCursor).toBe('string');

    const second = await t.call('GET', `/api/chat/conversations?q=${encodeURIComponent(tag)}&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    expect(second.status).toBe(200);
    expect(second.body.items).toHaveLength(5);
    expect(second.body.nextCursor).toBeNull();

    const seen = [...first.body.items, ...second.body.items].map((c: any) => c.id);
    expect(new Set(seen).size).toBe(55);
    expect(new Set(seen)).toEqual(new Set(ids));
  });
});

describe('message and title limits', () => {
  it('a message of 8001 characters is refused with the Chinese limit message', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: 'a'.repeat(8001), execution: 'review' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('消息最多 8000 个字，请分几次发送');
  });

  it('the automatic title stays valid when the question ends in emoji', async () => {
    const question = 'a'.repeat(39) + '😀😀';
    const { conversationId } = await exchange('好的', [], question);
    const conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    const title: string = conv.body.title;

    expect(Array.from(title).length).toBeLessThanOrEqual(40);
    const collapsed = Array.from(question.replace(/\s+/g, ' ').trim());
    expect(collapsed.slice(0, Array.from(title).length).join('')).toBe(title);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(title)).toBe(false);
    expect(JSON.stringify(title)).not.toMatch(/\\ud83d$/);
  });
});

describe('inbox delete', () => {
  it('deleting the same item twice gives 200 then 404', async () => {
    const row = await t.db.query("INSERT INTO inbox_items(title,body,source) VALUES ('删除测试','body','system') RETURNING id");
    const id = row.rows[0].id as string;

    const first = await t.call('DELETE', `/api/inbox/${id}`);
    expect(first.status).toBe(200);
    const second = await t.call('DELETE', `/api/inbox/${id}`);
    expect(second.status).toBe(404);
  });
});

describe('Apple health export upload checks', () => {
  it('a .zip that is not a zip is refused with APPLE_FILE_INVALID', async () => {
    const res = await t.call('POST', '/api/health/import/apple?name=export.zip', 'not a zip', { 'content-type': 'application/zip' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('APPLE_FILE_INVALID');
  });

  it('an .xml without HealthData is refused with APPLE_FILE_INVALID', async () => {
    const res = await t.call('POST', '/api/health/import/apple?name=export.xml', '<not-health/>', { 'content-type': 'application/xml' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('APPLE_FILE_INVALID');
  });

  it('a small well-formed export.xml with HealthData is accepted and returns an id', async () => {
    const res = await t.call('POST', '/api/health/import/apple?name=export.xml', '<HealthData locale="zh_CN"></HealthData>', { 'content-type': 'application/xml' });
    expect(res.status).toBe(200);
    expect(typeof res.body.id).toBe('string');
  });
});
