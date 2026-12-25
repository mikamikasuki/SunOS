import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Lookups the chat model requests run side by side, and their results go back to the model in the order asked.
// The model is stubbed; no real model call is made.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const journalAndTasks = { reply: '', proposals: [], lookups: [{ type: 'journal', ref: 'me' }, { type: 'tasks', ref: 'me' }] };

/** The text of the last user message the model was sent. */
function lastUserMessage(req: any): string {
  const users = (req.messages as { role: string; content: string }[]).filter((m) => m.role === 'user');
  return users[users.length - 1]?.content ?? '';
}

async function send(replies: unknown[], spy = vi.spyOn(t.ctx.ai, 'generate')) {
  spy.mockReset();
  replies.forEach((r) => spy.mockResolvedValueOnce(answer(r) as any));
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '我最近的记录和待办怎么样？', execution: 'review' });
  const calls = spy.mock.calls.map((c: any[]) => c[0]);
  spy.mockRestore();
  return { sent, calls };
}

describe('chat lookups', () => {
  it('sends lookup results back in the order the model asked, as one system message', async () => {
    await t.db.query("INSERT INTO tasks(title,status) VALUES ('交房租','todo')");
    await t.call('POST', '/api/journal', { date: new Date().toLocaleDateString('sv-SE'), kind: 'money', title: '花费 · 山姆', data: { amount: 120, direction: 'spend', category: '山姆' } });
    const { calls } = await send([journalAndTasks, { reply: '好的', proposals: [] }]);
    expect(calls).toHaveLength(2);
    const last = lastUserMessage(calls[1]);
    expect(last.startsWith('【系统提供的查询结果】')).toBe(true);
    expect(last.indexOf('记录统计')).toBeGreaterThan(-1);
    expect(last.indexOf('未完成待办')).toBeGreaterThan(-1);
    expect(last.indexOf('记录统计')).toBeLessThan(last.indexOf('未完成待办'));
  });

  it('starts the tasks lookup before the slow journal lookup has finished', async () => {
    const original = t.db.query.bind(t.db) as (...args: any[]) => Promise<any>;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let armed = false;
    let journalFinished = 0;
    let tasksStarted = 0;
    const spy = vi.spyOn(t.db, 'query').mockImplementation((async (sql: any, params?: any) => {
      const text = String(typeof sql === 'string' ? sql : sql?.text ?? '');
      if (armed && text.includes('FROM journal_entries')) {
        await sleep(300);
        const result = await original(sql, params);
        journalFinished = Date.now();
        return result;
      }
      if (armed && text.includes("FROM tasks WHERE status='todo'") && !tasksStarted) tasksStarted = Date.now();
      return original(sql, params);
    }) as any);
    try {
      const generate = vi.spyOn(t.ctx.ai, 'generate');
      generate.mockReset();
      // Arm the query timing once the model has answered and the lookups are about to run.
      generate.mockImplementationOnce(async () => { armed = true; return answer(journalAndTasks) as any; });
      generate.mockResolvedValueOnce(answer({ reply: '好的', proposals: [] }) as any);
      const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
      const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '我最近的记录和待办怎么样？', execution: 'review' });
      expect(sent.status).toBe(200);
      expect(journalFinished).toBeGreaterThan(0);
      expect(tasksStarted).toBeGreaterThan(0);
      // Sequential execution would start the tasks query only after the 300ms journal lookup finished.
      expect(tasksStarted).toBeLessThan(journalFinished);
    } finally {
      spy.mockRestore();
      vi.restoreAllMocks();
    }
  });

  it('still fails with CHAT_LOOKUP_LOOP when the same lookups are asked for three times', async () => {
    const { sent, calls } = await send([journalAndTasks, journalAndTasks, journalAndTasks, { reply: '不应该到这里', proposals: [] }]);
    expect(calls).toHaveLength(3);
    // The route stores the failure as the assistant turn (HTTP 200, failed: true), as other chat failures are.
    expect(sent.status).toBe(200);
    expect(sent.body.failed).toBe(true);
    expect(sent.body.assistant.error.code).toBe('CHAT_LOOKUP_LOOP');
    expect(sent.body.assistant.content).toContain('模型反复请求');
  });
});
