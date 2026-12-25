import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// A closed connection does not stop a chat reply; only POST …/cancel does. The model is a fake: ai.generate is stubbed.
let t: TestApp;
let listening = false;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => {
  vi.restoreAllMocks();
  if (listening) await t.app.close();
  await t?.close();
});

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls until the condition holds or the timeout passes. */
async function waitUntil(condition: () => boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs}ms`);
    await sleep(20);
  }
}

async function ensureListening() {
  if (listening) return (t.app.server.address() as { port: number }).port;
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  listening = true;
  return (t.app.server.address() as { port: number }).port;
}

describe('chat reply survives a closed connection', () => {
  it('finishes and saves the reply after the client disconnects, and reports replying while it is written', async () => {
    const port = await ensureListening();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => {
      await gate;
      return answer({ reply: '迟到的回答', proposals: [] }) as any;
    });
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const ac = new AbortController();
      const pending = fetch(`http://127.0.0.1:${port}/api/chat/conversations/${conv.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ content: '一个慢问题', execution: 'review' }),
        signal: ac.signal,
      }).catch((error: Error) => error);

      await waitUntil(() => spy.mock.calls.length > 0);
      ac.abort();
      await pending;
      await sleep(100);

      const during = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
      expect(during.replying).toBe(true);

      release();
      let after: any;
      const deadline = Date.now() + 5000;
      for (;;) {
        after = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
        if (after.replying === false) break;
        if (Date.now() > deadline) throw new Error('reply still in progress after 5s');
        await sleep(50);
      }
      const last = after.messages.at(-1);
      expect(last.role).toBe('assistant');
      expect(last.content).toBe('迟到的回答');
      expect(last.content).not.toContain('停止');
      expect(last.content).not.toContain('没能完成');
    } finally {
      release?.();
      spy.mockRestore();
    }
  }, 20_000);

  it('explicit cancel still aborts the reply and saves the stopped text', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation((req: any) => new Promise((_resolve, reject) => {
      req.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }) as any);
    try {
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const pending = t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '写一个很长的回答' });
      await waitUntil(() => spy.mock.calls.length > 0);

      const during = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
      expect(during.replying).toBe(true);

      const cancelled = await t.call('POST', `/api/chat/conversations/${conv.id}/cancel`);
      expect(cancelled.body).toEqual({ ok: true, cancelled: true });

      const res = await pending;
      expect(res.body.failed).toBe(true);
      expect(res.body.assistant.content).toBe('已按你的要求停止回答。问题已保存，可以修改后重新发送。');

      const after = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
      expect(after.replying).toBe(false);
      expect(after.messages.at(-1).content).toBe('已按你的要求停止回答。问题已保存，可以修改后重新发送。');
    } finally {
      spy.mockRestore();
    }
  }, 20_000);

  it('GET for an idle conversation reports replying false', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('GET', `/api/chat/conversations/${conv.id}`);
    expect(res.status).toBe(200);
    expect(res.body.replying).toBe(false);
  });
});
