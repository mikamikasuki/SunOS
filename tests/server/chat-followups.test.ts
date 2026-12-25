import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanFollowups } from '../../apps/server/src/chat/agent.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Follow-up buttons: the reply may suggest 2-3 short next questions. They are cleaned on the server, saved on the
// assistant message as meta.followups, and never shown next to an ask card. The model is a fake: ai.generate is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const kindOf = (req: any) => req.schema?.required?.includes('situationKnown') ? 'route' : req.schema?.required?.includes('evidence') ? 'pulse' : req.schema?.required?.[0] === 'notes' ? 'analysis' : 'reply';

const savingsAsk = {
  why: '结论取决于你能撑多久',
  questions: [
    { id: 'savings', label: '存款能撑多久？', kind: 'choice', options: ['3 个月', '6 个月', '12 个月以上'] },
    { id: 'family', label: '有没有需要你负担的家人', kind: 'choice', options: ['有', '没有'] },
  ],
};

describe('cleanFollowups', () => {
  const question = '这个月花得怎么样？';

  it('keeps the first two good items and drops the generic 还有什么想问的', () => {
    expect(cleanFollowups(['房租占比正常吗？', '怎么省餐饮钱？', '还有什么想问的？'], question)).toEqual(['房租占比正常吗？', '怎么省餐饮钱？']);
  });

  it('drops an item longer than 24 characters', () => {
    const long = '这个月的房租餐饮和交通加起来占了我全部收入的比例是不是太高了呢你觉得';
    expect(long.length).toBeGreaterThan(24);
    expect(cleanFollowups([long, '房租占比正常吗？', '怎么省餐饮钱？'], question)).toEqual(['房租占比正常吗？', '怎么省餐饮钱？']);
  });

  it('removes duplicates that differ only in spaces or punctuation', () => {
    expect(cleanFollowups(['房租占比正常吗？', '房租占比 正常吗', '怎么省餐饮钱？'], question)).toEqual(['房租占比正常吗？', '怎么省餐饮钱？']);
  });

  it('removes the question the user just asked, ignoring punctuation', () => {
    expect(cleanFollowups(['这个月花得怎么样', '怎么省餐饮钱？', '房租能压到多少？'], question)).toEqual(['怎么省餐饮钱？', '房租能压到多少？']);
  });

  it('keeps at most three items', () => {
    expect(cleanFollowups(['房租占比正常吗？', '怎么省餐饮钱？', '房租能压到多少？', '交通费怎么算？'], question))
      .toEqual(['房租占比正常吗？', '怎么省餐饮钱？', '房租能压到多少？']);
  });

  it('returns an empty list when fewer than two items are left', () => {
    expect(cleanFollowups(['房租占比正常吗？', '谢谢你', '还有什么想问的？'], question)).toEqual([]);
    expect(cleanFollowups(undefined, question)).toEqual([]);
  });
});

describe('followups in chat', () => {
  it('saves the followups on the assistant message and returns them with the conversation', async () => {
    const followups = ['房租占比正常吗？', '怎么省餐饮钱？'];
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'personal', situationKnown: true }) as any;
      if (kind === 'analysis') return answer({ notes: '分析' }) as any;
      return answer({ reply: '这个月支出基本在正常范围内。', proposals: [], lookups: [], followups }) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '这个月花得怎么样？' })).body;
    expect(sent.assistant.followups).toEqual(followups);
    expect(sent.assistant.ask ?? null).toBeNull();

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === sent.assistant.id);
    expect(saved.followups).toEqual(followups);
  });

  it('saves no followups on a message that shows an ask card', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'personal', situationKnown: false }) as any;
      if (kind === 'analysis') return answer({ notes: '分析' }) as any;
      return answer({
        reply: '先问两件事，再给判断。',
        proposals: [],
        lookups: [],
        ask: savingsAsk,
        followups: ['房租占比正常吗？', '怎么省餐饮钱？'],
      }) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '我想换工作，应该怎么办？' })).body;
    expect(sent.assistant.ask.questions.map((q: any) => q.id)).toEqual(['savings', 'family']);
    expect(sent.assistant.followups ?? []).toEqual([]);

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === sent.assistant.id);
    expect(saved.ask.questions[0].id).toBe('savings');
    expect(saved.followups ?? []).toEqual([]);
  });
});
