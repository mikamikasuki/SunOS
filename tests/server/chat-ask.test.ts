import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mentionsProposal, sanitizeAsk } from '../../apps/server/src/chat/agent.js';
import { decisionProblems, type DecisionPrep } from '../../apps/server/src/thinking/decision.js';
import { setupTestApp, type TestApp } from './helpers.js';

// The ask card: the reply may ask up to three short questions; answers are saved on the asking message and the
// model's history says whether they were answered. The model is a fake: ai.generate is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
// 'verify' is the claim-by-claim check, 'calc' the decision-calculation input call and 'laws' the 六律 review (all added 2026-11-14).
const kindOf = (req: any) => req.schema?.properties?.points?.items?.properties?.basis ? 'opposing' : req.schema?.properties?.claims?.items?.properties?.verdict ? 'verify' : req.schema?.required?.includes('applicable') ? 'calc' : req.schema?.required?.includes('checks') ? 'laws' : req.schema?.required?.includes('situationKnown') ? 'route' : req.schema?.required?.includes('evidence') ? 'pulse' : req.schema?.required?.[0] === 'notes' ? 'analysis' : 'reply';

const savingsAsk = {
  why: '结论取决于你能撑多久',
  questions: [
    { id: 'savings', label: '存款能撑多久？', kind: 'choice', options: ['3 个月', '6 个月', '12 个月以上'] },
    { id: 'family', label: '有没有需要你负担的家人', kind: 'choice', options: ['有', '没有'] },
  ],
};

const prep = (over: Partial<DecisionPrep> = {}): DecisionPrep => ({
  kind: 'personal', situationKnown: false, decisive: [], evidence: [], evidenceNote: '', analysis: '',
  usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, ...over,
});

const twoBranches = '如果你存款能撑两年：可以申请。如果你撑不到一年：先读在职。';

describe('sanitizeAsk', () => {
  it('keeps at most three distinct questions', () => {
    const ask = sanitizeAsk({ why: '为了判断', questions: ['A', 'B', 'C', 'D', 'E'].map((x, i) => ({ id: `q${i}`, label: `问题${x}`, kind: 'text' })) });
    expect(ask?.questions.map((q) => q.label)).toEqual(['问题A', '问题B', '问题C']);
  });

  it('merges questions whose labels differ only in spaces or question marks', () => {
    const ask = sanitizeAsk({ why: '', questions: [
      { id: 'a', label: '存款能撑多久？', kind: 'text' },
      { id: 'b', label: '存款 能撑多久', kind: 'text' },
      { id: 'c', label: '存款能撑多久?', kind: 'text' },
    ] });
    expect(ask?.questions).toHaveLength(1);
    expect(ask?.questions[0].label).toBe('存款能撑多久？');
  });

  it('turns a choice question with one option into a text question', () => {
    const ask = sanitizeAsk({ why: '', questions: [{ id: 'x', label: '城市', kind: 'choice', options: ['北京'] }] });
    expect(ask?.questions[0].kind).toBe('text');
    expect(ask?.questions[0]).not.toHaveProperty('options');
  });

  it('keeps the first six options of a choice question', () => {
    const options = ['一', '二', '三', '四', '五', '六', '七', '八'];
    const ask = sanitizeAsk({ why: '', questions: [{ id: 'x', label: '选一个', kind: 'multi', options }] });
    expect(ask?.questions[0].kind).toBe('multi');
    expect(ask?.questions[0].options).toEqual(options.slice(0, 6));
  });

  it('lowercases ids and strips characters outside a-z, 0-9 and underscore', () => {
    const ask = sanitizeAsk({ why: '', questions: [{ id: 'Savings!', label: '存款', kind: 'text' }] });
    expect(ask?.questions[0].id).toBe('savings');
  });

  it('gives unique ids when two questions share an id', () => {
    const ask = sanitizeAsk({ why: '', questions: [{ id: 'a', label: '问一', kind: 'text' }, { id: 'a', label: '问二', kind: 'text' }] });
    expect(ask?.questions.map((q) => q.id)).toEqual(['a', 'a2']);
  });

  it('returns null when no usable question is left', () => {
    expect(sanitizeAsk({ why: '为了判断', questions: [] })).toBeNull();
    expect(sanitizeAsk({ why: '为了判断', questions: [{ label: '   ' }] })).toBeNull();
  });

  it('returns null for values that are not an object', () => {
    expect(sanitizeAsk(null)).toBeNull();
    expect(sanitizeAsk(undefined)).toBeNull();
    expect(sanitizeAsk('存款能撑多久？')).toBeNull();
    expect(sanitizeAsk(42)).toBeNull();
  });
});

describe('ask card in chat', () => {
  it('returns the ask on the reply and shows it when the conversation is loaded', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValueOnce(answer({ reply: '先问两件事，再给判断。', proposals: [], lookups: [], ask: savingsAsk }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '我想换工作，应该怎么办？' })).body;
    expect(sent.assistant.ask.questions.map((q: any) => q.id)).toEqual(['savings', 'family']);
    expect(sent.assistant.ask.answers).toBeUndefined();

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === sent.assistant.id);
    expect(saved.ask.questions[0]).toMatchObject({ id: 'savings', label: '存款能撑多久？', kind: 'choice' });
    expect(saved.ask.questions[0].options).toEqual(['3 个月', '6 个月', '12 个月以上']);
  });

  it('saves answers on the asking message and tells the model they were answered', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockResolvedValueOnce(answer({ reply: '先问两件事。', proposals: [], lookups: [], ask: savingsAsk }) as any)
      .mockResolvedValueOnce(answer({ reply: '存款够六个月，可以试。', proposals: [], lookups: [] }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const first = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '我想换工作。' })).body;

    const followUp = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, {
      content: '存款大概这么多。',
      answers: { messageId: first.assistant.id, values: { savings: '6 个月' } },
    })).body;
    expect(followUp.assistant.content).toContain('六个月');

    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const asked = loaded.messages.find((m: any) => m.id === first.assistant.id);
    expect(asked.ask.answers).toEqual({ savings: '6 个月' });

    const modelMessages = spy.mock.calls.at(-1)![0].messages as { role: string; content: string }[];
    const history = modelMessages.map((m) => m.content).join('\n');
    expect(history).toContain('用户已回答');
    expect(history).not.toContain('用户还没回答');
  });

  it('ignores answers that point to an ask in another conversation', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer({ reply: '好的。', proposals: [], lookups: [] }) as any);
    const owner = (await t.call('POST', '/api/chat/conversations', {})).body;
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValueOnce(answer({ reply: '先问两件事。', proposals: [], lookups: [], ask: savingsAsk }) as any);
    const askedElsewhere = (await t.call('POST', `/api/chat/conversations/${owner.id}/messages`, { content: '我想换工作。' })).body;

    const other = (await t.call('POST', '/api/chat/conversations', {})).body;
    await t.call('POST', `/api/chat/conversations/${other.id}/messages`, {
      content: '存款六个月。',
      answers: { messageId: askedElsewhere.assistant.id, values: { savings: '6 个月' } },
    });

    const loaded = (await t.call('GET', `/api/chat/conversations/${owner.id}`)).body;
    const asked = loaded.messages.find((m: any) => m.id === askedElsewhere.assistant.id);
    expect(asked.ask.answers).toBeUndefined();
  });
});

describe('ask in decision problems', () => {
  it('asks for an ask card when the situation is unknown and the reply has none', () => {
    const problems = decisionProblems(twoBranches, prep(), false);
    expect(problems.some((p) => p.includes('ask'))).toBe(true);
  });

  it('does not ask for one when the reply already has an ask', () => {
    const problems = decisionProblems(twoBranches, prep(), true);
    expect(problems.some((p) => p.includes('ask'))).toBe(false);
  });

  it('does not ask for one when the situation is known', () => {
    const problems = decisionProblems(twoBranches, prep({ situationKnown: true }), false);
    expect(problems.some((p) => p.includes('ask'))).toBe(false);
  });
});

describe('ask repair in the decision flow', () => {
  it('repairs a decision reply that has branches but no ask, and saves the ask from the second reply', async () => {
    let replies = 0;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'personal', situationKnown: false }) as any;
      if (kind === 'calc') return answer({ applicable: false, unit: '万元', tolerance: null, options: [] }) as any;
      if (kind === 'laws') return answer({ checks: [] }) as any;
      if (kind === 'verify') return answer({ claims: [] }) as any;
      if (kind === 'opposing') return answer({ points: [] }) as any;
      if (kind === 'analysis') return answer({ notes: '分析' }) as any;
      replies++;
      return answer(replies === 1
        ? { reply: `取决于两个条件。${twoBranches}`, proposals: [], lookups: [] }
        : { reply: `取决于两个条件，请先回答下面的问题。${twoBranches}`, proposals: [], lookups: [], ask: savingsAsk }) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '要不要辞职读全日制 MBA？' })).body;

    const replyCalls = spy.mock.calls.filter(([req]: any) => kindOf(req) === 'reply');
    expect(replyCalls).toHaveLength(2);
    const repair = (replyCalls[1][0] as any).messages.at(-1);
    expect(JSON.stringify(repair)).toContain('ask');
    expect(sent.assistant.ask.questions.length).toBeGreaterThan(0);
    expect(sent.assistant.ask.questions[0].id).toBe('savings');
  });
});

describe('ask suppression and proposal wording', () => {
  it('drops the ask when the latest message is a 【补充信息】 answer', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer({ reply: '杭州的情况下可以先试。', proposals: [], lookups: [], ask: savingsAsk }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '【补充信息】城市=杭州' })).body;
    expect(sent.assistant.ask ?? null).toBeNull();
    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === sent.assistant.id);
    expect(saved.ask ?? null).toBeNull();
  });

  it('drops the ask and skips the ask repair when the decision router says the situation is known', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'personal', situationKnown: true }) as any;
      if (kind === 'calc') return answer({ applicable: false, unit: '万元', tolerance: null, options: [] }) as any;
      if (kind === 'laws') return answer({ checks: [] }) as any;
      if (kind === 'verify') return answer({ claims: [] }) as any;
      if (kind === 'opposing') return answer({ points: [] }) as any;
      if (kind === 'analysis') return answer({ notes: '分析' }) as any;
      return answer({ reply: '已经有足够信息：读 MBA 的回报取决于你目前的岗位。如果你在晋升通道上：建议先不辞职。如果你已经被卡住：建议申请。', proposals: [], lookups: [], ask: savingsAsk }) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '要不要辞职读全日制 MBA？' })).body;
    const replyCalls = spy.mock.calls.filter(([req]: any) => kindOf(req) === 'reply');
    expect(replyCalls).toHaveLength(1);
    expect(sent.assistant.ask ?? null).toBeNull();
  });

  it('recognises a proposal that is described but not attached', () => {
    expect(mentionsProposal('我提议新建一张「线性代数」知识地图，确认后生效。')).toBe(true);
    expect(mentionsProposal('最近 30 天你花了 1883 元。')).toBe(false);
  });

  it('asks the model again when the reply describes a proposal with no proposal attached, then saves the second one', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate')
      .mockResolvedValueOnce(answer({ reply: '我提议新建一张知识地图，确认后生效。', proposals: [], lookups: [] }) as any)
      .mockResolvedValueOnce(answer({
        reply: '我提议新建一张「线性代数」知识地图，确认后生效。',
        proposals: [{ kind: 'create_map', title: '线性代数', args: { kind: 'knowledge', prompt: '线性代数入门' } }],
        lookups: [],
      }) as any);
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '帮我学线性代数' })).body;
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
    const replyCalls = spy.mock.calls.filter(([req]: any) => kindOf(req) === 'reply');
    expect(replyCalls).toHaveLength(2);
    expect(sent.assistant.proposals[0].kind).toBe('create_map');
  });
});
