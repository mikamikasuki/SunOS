import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// A conversation left while its reply is being written can be found again: the history names it after the question
// at once, marks it as replying, and the conversation reports the progress steps so far. The model is stubbed and held.
let t: TestApp;
let listening = false;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_chat_replying' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); if (listening) await t.app.close(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function port() {
  if (!listening) { await t.app.listen({ port: 0, host: '127.0.0.1' }); listening = true; }
  return (t.app.server.address() as { port: number }).port;
}

describe('chat history while a reply is being written', () => {
  it('lists the conversation under its question, marked replying, with progress, and clears the mark when saved', async () => {
    const p = await port();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => { await gate; return answer({ reply: '复利是利滚利。', proposals: [] }) as any; });
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      expect(conv.title).toBe('新对话');
      const ac = new AbortController();
      const pending = fetch(`http://127.0.0.1:${p}/api/chat/conversations/${conv.id}/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ content: '用一句话解释复利', execution: 'review' }), signal: ac.signal,
      }).catch((e: Error) => e);
      for (let i = 0; !spy.mock.calls.length; i++) { if (i > 250) throw new Error('model not called'); await sleep(20); }
      // The page is left mid-answer.
      ac.abort();
      await pending;

      const item = (await t.call('GET', '/api/chat/conversations')).body.items.find((c: any) => c.id === conv.id);
      expect(item.title).toBe('用一句话解释复利');
      expect(item.replying).toBe(true);
      const during = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
      expect(during.replying).toBe(true);
      expect(Array.isArray(during.progress)).toBe(true);
      for (const step of during.progress) expect(step).toMatchObject({ label: expect.any(String), at: expect.any(Number) });

      release();
      let after: any;
      for (let i = 0; ; i++) {
        after = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
        if (!after.replying) break;
        if (i > 250) throw new Error('reply still in progress');
        await sleep(20);
      }
      expect(after.progress).toBeUndefined();
      expect(after.messages.at(-1)).toMatchObject({ role: 'assistant', content: '复利是利滚利。' });
      const done = (await t.call('GET', '/api/chat/conversations')).body.items.find((c: any) => c.id === conv.id);
      expect(done.replying).toBeUndefined();
      expect(done.title).toBe('用一句话解释复利');
    } finally { release?.(); spy.mockRestore(); }
  }, 20_000);

  it('a title the user changes while the reply is written is kept', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => { await gate; return answer({ reply: '好的。', proposals: [] }) as any; });
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const pending = t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '帮我想个周末计划', execution: 'review' });
      for (let i = 0; !spy.mock.calls.length; i++) { if (i > 250) throw new Error('model not called'); await sleep(20); }
      expect((await t.call('PATCH', `/api/chat/conversations/${conv.id}`, { title: '周末' })).status).toBe(200);
      release();
      expect((await pending).status).toBe(200);
      expect((await t.call('GET', `/api/chat/conversations/${conv.id}`)).body.title).toBe('周末');
    } finally { release?.(); spy.mockRestore(); }
  }, 20_000);
});
