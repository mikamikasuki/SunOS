import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Exporting a conversation as Markdown. The model is stubbed; no real calls.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_export' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

/** Creates a conversation (optionally renamed) and returns its id. */
async function newConversation(title?: string): Promise<string> {
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  if (title) {
    const renamed = await t.call('PATCH', `/api/chat/conversations/${conv.id}`, { title });
    expect(renamed.status).toBe(200);
  }
  return conv.id as string;
}

/** Sends one question into an existing conversation with the model stubbed to return the given reply; review mode, so nothing auto-applies. */
async function ask(conversationId: string, reply: string, proposals: any[] = [], question = '这周的花销怎么样') {
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => ({ text: '', json: { reply, proposals, lookups: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 }) as any);
  try {
    const sent = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: question, execution: 'review' });
    expect(sent.status).toBe(200);
    return { userId: sent.body.user.id as string, assistantId: sent.body.assistant.id as string };
  } finally {
    spy.mockRestore();
  }
}

/** Exchange helper in the style of chat-actions.test.ts: a fresh conversation with one question and reply. */
async function exchange(reply: string, proposals: any[] = [], question = '这周的花销怎么样') {
  const conversationId = await newConversation();
  const ids = await ask(conversationId, reply, proposals, question);
  return { conversationId, ...ids };
}

/** GET the export through the app, keeping the response headers (the shared helper returns only the body). */
async function exportFile(url: string): Promise<{ status: number; headers: Record<string, unknown>; raw: string }> {
  const res = await t.app.inject({ method: "GET", url, remoteAddress: "127.0.0.1" });
  return { status: res.statusCode, headers: res.headers, raw: res.body };
}

function decodeFilename(disposition: string): string {
  const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
  if (!match) throw new Error(`no filename* in ${disposition}`);
  return decodeURIComponent(match[1]);
}

describe('chat conversation export', () => {
  it('exports two exchanges as an attachment with the title, both questions and replies in order, and the message count', async () => {
    const conversationId = await newConversation('花销回顾');
    await ask(conversationId, '这周餐饮支出偏高，主要在外卖。', [], '这周花销怎么样');
    await ask(conversationId, '下周可以把外卖控制在每周三次以内。', [], '下周怎么省');

    const res = await exportFile(`/api/chat/conversations/${conversationId}/export`);
    expect(res.status).toBe(200);
    const contentType = String(res.headers['content-type'] ?? '');
    expect(contentType.startsWith('text/markdown')).toBe(true);

    const disposition = String(res.headers["content-disposition"] ?? "");
    expect(disposition).toContain('attachment');
    expect(disposition).toContain("filename*=UTF-8''");
    expect(decodeFilename(disposition)).toBe('花销回顾.md');
    expect(disposition).toContain(encodeURIComponent('花销回顾.md'));

    const body = res.raw;
    expect(body.startsWith('# 花销回顾')).toBe(true);
    expect(body).toContain('共 4 条消息');
    const order = ['这周花销怎么样', '这周餐饮支出偏高，主要在外卖。', '下周怎么省', '下周可以把外卖控制在每周三次以内。'].map((s) => body.indexOf(s));
    for (const i of order) expect(i).toBeGreaterThan(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('lists applied proposals as 已应用 and pending ones as 未处理', async () => {
    const conversationId = await newConversation('山姆与早餐');
    const proposals = [
      { kind: 'log_money', title: '山姆', args: { direction: 'spend', amount: 120, category: '山姆' } },
      { kind: 'log_money', title: '早餐', args: { direction: 'spend', amount: 20, category: '早餐' } },
    ];
    const { assistantId } = await ask(conversationId, '我提议记两笔支出，确认后生效。', proposals, '记一下山姆 120 元和早餐 20 元');
    const applied = await t.call('POST', `/api/chat/messages/${assistantId}/proposals/0/apply`);
    expect(applied.status).toBe(200);

    const res = await exportFile(`/api/chat/conversations/${conversationId}/export`);
    expect(res.status).toBe(200);
    expect(res.raw).toContain('操作：');
    expect(res.raw).toContain('- 山姆（已应用）');
    expect(res.raw).toContain('- 早餐（未处理）');
  });

  it('keeps the filename free of / and ? while the heading keeps the original title', async () => {
    const title = 'A/B?🎉 花销';
    const conversationId = await newConversation(title);
    await ask(conversationId, '好的。', [], '记录一下');

    const res = await exportFile(`/api/chat/conversations/${conversationId}/export`);
    expect(res.status).toBe(200);
    const name = decodeFilename(String(res.headers["content-disposition"] ?? ""));
    expect(name.endsWith('.md')).toBe(true);
    expect(name).not.toContain('/');
    expect(name).not.toContain('?');
    expect(name).not.toMatch(/[\r\n]/);
    expect(res.raw).toContain(`# ${title}`);
  });

  it('answers an unknown id with 404 and a malformed id with 400, never 500', async () => {
    const unknown = await exportFile("/api/chat/conversations/00000000-0000-4000-8000-000000000000/export");
    expect(unknown.status).toBe(404);
    const malformed = await exportFile("/api/chat/conversations/not-a-uuid/export");
    expect(malformed.status).toBe(400);
    expect(unknown.status).not.toBe(500);
    expect(malformed.status).not.toBe(500);
  });

  it('includes markdown headings and code fences in a reply verbatim', async () => {
    const reply = [
      '## 本周小结',
      '',
      '```ts',
      'const total = 120 + 20;',
      '```',
      '',
      '- 餐饮：140 元',
    ].join('\n');
    const { conversationId } = await exchange(reply, [], '总结一下');

    const res = await exportFile(`/api/chat/conversations/${conversationId}/export`);
    expect(res.status).toBe(200);
    expect(res.raw).toContain(reply);
  });
});
