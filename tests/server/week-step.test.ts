import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';
import { decisionProblems, hasWeekStep, type DecisionPrep } from '../../apps/server/src/thinking/decision.js';

// 「这周先做」 paragraph: the helper itself (Part A), the decisionProblems rule (Part B) and the chat rewrite (Part C).
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const PROBLEM = '回答最后缺少「这周先做」';
const WEEK = '**这周先做**：给三个学长发消息，问真机开放时间。';
// Plain filler with no method names, no 「容易进入」, no unsourced statistics and no earlier-answer wording.
const FILLER = '这个决定要看你手上几件具体的事，先把它们列清楚，再逐条对照自己的情况。';
const longNoStep = FILLER.repeat(Math.ceil(300 / FILLER.length));
const shortNoStep = '这个决定要看几件具体的事，先别急着定。';

const prepFor = (situationKnown: boolean): DecisionPrep => ({
  kind: 'personal', situationKnown, decisive: [], evidence: [], evidenceNote: '', analysis: '',
  calc: null, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
} as unknown as DecisionPrep);

describe('hasWeekStep', () => {
  it('accepts a bold label followed by a concrete step', () => {
    expect(hasWeekStep('**这周先做**：给三个学长发消息，问真机开放时间')).toBe(true);
  });
  it('accepts the 本周 variant', () => {
    expect(hasWeekStep('本周先做：查 5 家公司的招聘要求并记在表里')).toBe(true);
  });
  it('accepts a heading followed by a sentence on the next line', () => {
    expect(hasWeekStep('### 这周先做\n去查一下这个岗位')).toBe(true);
  });
  it('rejects replies without the phrase', () => {
    expect(hasWeekStep('先别辞职，先把存款和目标行业的情况查清楚再说。')).toBe(false);
  });
  it('rejects the phrase with nothing after it, only punctuation, or fewer than 8 characters', () => {
    expect(hasWeekStep('这周先做')).toBe(false);
    expect(hasWeekStep('这周先做：。。。！！')).toBe(false);
    expect(hasWeekStep('这周先做：查资料')).toBe(false);
  });
  it('documents a false positive: a past-tense sentence containing the phrase counts as a step', () => {
    // 「这周先做完了报告」 describes something already done, not a plan for this week. The helper only looks for the
    // phrase and a following run of 8+ characters, so it returns true. Known limitation, asserted as the code behaves.
    expect(hasWeekStep('我们这周先做完了报告，下周再说。')).toBe(true);
  });
  it('does not match the phrase inside an unrelated word', () => {
    // 「这周先」 followed by a different verb is not the phrase.
    expect(hasWeekStep('这周先去看看房子，周末再说吧。')).toBe(false);
  });
});

describe('decisionProblems: 这周先做 rule', () => {
  const find = (reply: string, situationKnown: boolean, asked = true) =>
    decisionProblems(reply, prepFor(situationKnown), asked).filter((p) => p.startsWith(PROBLEM));

  it('flags a long known-situation reply without the paragraph', () => {
    expect(find(longNoStep, true)).toHaveLength(1);
  });
  it('does not flag the same reply once the paragraph is present', () => {
    expect(find(`${longNoStep}\n\n${WEEK}`, true)).toHaveLength(0);
  });
  it('never flags when the situation is unknown', () => {
    expect(find(longNoStep, false)).toHaveLength(0);
    expect(find(longNoStep, false, false)).toHaveLength(0);
  });
  it('does not flag a reply of 150 characters', () => {
    const reply = FILLER.repeat(Math.ceil(150 / FILLER.length)).slice(0, 150);
    expect(reply.length).toBe(150);
    expect(find(reply, true)).toHaveLength(0);
  });
  it('treats asked and not asked the same for this rule', () => {
    expect(find(longNoStep, true, true)).toHaveLength(1);
    expect(find(longNoStep, true, false)).toHaveLength(1);
    expect(find(`${longNoStep}\n\n${WEEK}`, true, false)).toHaveLength(0);
    expect(find(shortNoStep, true, false)).toHaveLength(0);
  });
});

describe('chat route: 这周先做 rewrite', () => {
  const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
  const kindOf = (req: any) => req.schema?.required?.includes('situationKnown') ? 'route' : req.schema?.required?.includes('applicable') ? 'calc' : req.schema?.required?.includes('checks') ? 'laws' : req.schema?.required?.includes('evidence') ? 'pulse' : req.schema?.required?.[0] === 'notes' ? 'analysis' : req.schema?.properties?.claims ? 'verify' : req.schema?.properties?.points ? 'opposing' : 'reply';
  const stubs = (kind: string) => {
    if (kind === 'route') return { kind: 'personal', situationKnown: true };
    if (kind === 'calc') return { applicable: false, unit: '万元', tolerance: null, options: [] };
    if (kind === 'laws') return { checks: [] };
    if (kind === 'verify') return { claims: [] };
    if (kind === 'opposing') return { points: [] };
    if (kind === 'analysis') return { notes: '分析' };
    return undefined;
  };
  const question = '要不要辞职去读全日制研究生？我存款 15 万，月薪 1.2 万，可以撑两年。';

  async function run(handle: (n: number) => unknown) {
    const seen: any[] = [];
    const count: Record<string, number> = {};
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      count[kind] = (count[kind] ?? 0) + 1;
      seen.push({ kind, req });
      const stub = stubs(kind);
      if (stub !== undefined) return answer(stub) as any;
      if (kind !== 'reply') return answer({}) as any;
      return answer(handle(count[kind])) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: question })).body;
    spy.mockRestore();
    return { seen, sent };
  }

  it('asks for one rewrite that names the step, and delivers the second answer', async () => {
    const { seen, sent } = await run((n) => n === 1
      ? { reply: longNoStep, proposals: [], lookups: [] }
      : { reply: `${longNoStep}\n\n${WEEK}`, proposals: [], lookups: [] });
    const replies = seen.filter((s) => s.kind === 'reply');
    expect(replies).toHaveLength(2);
    const rewrite = JSON.stringify(replies[1].req.messages.at(-1));
    expect(rewrite).toContain('这周先做');
    expect(sent.assistant.content).toContain('这周先做');
  });

  it('delivers the answer without looping when both drafts lack the paragraph', async () => {
    const { seen, sent } = await run(() => ({ reply: longNoStep, proposals: [], lookups: [] }));
    const replies = seen.filter((s) => s.kind === 'reply');
    expect(replies.length).toBeGreaterThanOrEqual(1);
    expect(replies.length).toBeLessThanOrEqual(2);
    expect(seen.length).toBeLessThanOrEqual(8);
    expect(typeof sent.assistant.content).toBe('string');
    expect(sent.assistant.content.length).toBeGreaterThan(200);
  });
});
