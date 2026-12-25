import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// The rewrite checks in agent.respond(): each check fires at most its own number of times, the first failing one
// asks for one rewrite, and the names of the checks that fired are kept on the saved message as `checks`.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** Sends one message in review mode; the stub answers each generate call with the next item of `rounds`. */
async function send(content: string, rounds: unknown[]) {
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockReset();
  rounds.forEach((r) => spy.mockResolvedValueOnce(answer(r) as any));
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content, execution: 'review' });
  const calls = spy.mock.calls.length;
  spy.mockRestore();
  return { sent, calls };
}

describe('chat rewrite checks', () => {
  it('rewrites an action claim once it has a proposal to back it, recording the action check', async () => {
    const { sent, calls } = await send('帮我记一下明天交房租', [
      { reply: '我已经帮你加了一条待办', proposals: [], lookups: [] },
      { reply: '我提议加一条待办，确认后生效。', proposals: [{ kind: 'add_tasks', title: '交房租', args: { items: [{ title: '交房租' }] } }], lookups: [] },
    ]);
    expect(sent.status).toBe(200);
    expect(calls).toBe(2);
    expect(sent.body.assistant.checks).toEqual(['action']);
  });

  it('gives up on proposals after three failed rewrites and keeps the fourth answer', async () => {
    const bad = { reply: '记一笔负数。', proposals: [{ kind: 'log_money', title: '错误记录', args: { direction: 'spend', amount: -5 } }], lookups: [] };
    const good = { reply: '好的，我会记下这笔花费。', proposals: [{ kind: 'log_money', title: '山姆', args: { direction: 'spend', amount: 120, category: '山姆' } }], lookups: [] };
    const { sent, calls } = await send('在山姆花了 120', [bad, bad, bad, good]);
    expect(calls).toBe(4);
    expect(sent.body.assistant.checks).toEqual(['proposals', 'proposals', 'proposals']);
    expect(sent.body.assistant.proposals).toHaveLength(1);
  });

  it('rewrites a first answer that points to an unseen previous answer', async () => {
    const { sent, calls } = await send('帮我想一个周末计划', [
      { reply: '我上一条已经给出了判断，这里不再重复。', proposals: [], lookups: [] },
      { reply: '周六去爬山，周日整理房间。', proposals: [], lookups: [] },
    ]);
    expect(calls).toBe(2);
    expect(sent.body.assistant.checks).toEqual(['unseen']);
    expect(sent.body.assistant.content).toBe('周六去爬山，周日整理房间。');
  });

  it('saves no checks field when the first reply is clean', async () => {
    const { sent, calls } = await send('解释一下复利。', [{ reply: '复利是利息再产生利息。', proposals: [], lookups: [] }]);
    expect(calls).toBe(1);
    expect(sent.body.assistant).not.toHaveProperty('checks');
  });

  it('fires the action check at most once and saves the final reply as is', async () => {
    const claim = { reply: '我已经帮你加了一条待办', proposals: [], lookups: [] };
    const { sent, calls } = await send('再帮我记一件事', [claim, { reply: '我已经帮你加好了那条待办', proposals: [], lookups: [] }]);
    expect(calls).toBe(2);
    expect(sent.body.assistant.checks).toEqual(['action']);
    expect(sent.body.assistant.content).toBe('我已经帮你加好了那条待办');
  });
});
