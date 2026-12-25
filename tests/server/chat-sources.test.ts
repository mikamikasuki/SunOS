import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';
import { citedSources, decisionContext, type DecisionEvidence, type DecisionPrep } from '../../apps/server/src/thinking/decision.js';

// Feature 1.9: [n] markers in decision replies point at reality-check entries and are listed as sources.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const kindOf = (req: any) => req.schema?.required?.includes('situationKnown') ? 'route' : req.schema?.required?.includes('evidence') ? 'pulse' : req.schema?.required?.[0] === 'notes' ? 'analysis' : 'reply';

const today = new Date().toISOString().slice(0, 10);
const recent = `${today.slice(0, 4)}-05`;

const entries: DecisionEvidence[] = [
  { claim: '就业市场容易进', reality: '应届生失业率 18.9%', source: '国家统计局公告', date: recent, dataType: '官方统计', stake: false, tilt: 'pessimistic' },
  { claim: '数据岗位很多', reality: '面向 0-2 年经验的岗位占比 3.2%', source: '某招聘平台研究报告', date: recent, dataType: '大样本数据', stake: false, tilt: 'pessimistic' },
  { claim: '转行一年就能拿 offer', reality: '未见可靠数据', source: '某培训机构公众号', date: recent, dataType: '观点', stake: true, tilt: 'optimistic' },
];

describe('citedSources', () => {
  it('keeps in-range markers, rewrites combined markers and lists sources sorted by n', () => {
    const r = citedSources('失业率 18.9%[2]，另见[1,3]。', entries);
    expect(r.reply).toBe('失业率 18.9%[2]，另见[1][3]。');
    expect(r.sources.map((s) => s.n)).toEqual([1, 2, 3]);
    expect(r.sources[1]).toMatchObject({ n: 2, source: '某招聘平台研究报告', date: recent, dataType: '大样本数据', stake: false, weak: false });
  });

  it('accepts full-width comma and a 、 separated list', () => {
    const r = citedSources('见[1，3]和[2、3]。', entries);
    expect(r.reply).toBe('见[1][3]和[2][3]。');
    expect(r.sources.map((s) => s.n)).toEqual([1, 2, 3]);
  });

  it('removes an out-of-range marker from the text and lists no source for it', () => {
    const r = citedSources('结论未知[9]。', entries);
    expect(r.reply).toBe('结论未知。');
    expect(r.sources).toEqual([]);
  });

  it('marks an optimistic entry with a stake as weak', () => {
    const r = citedSources('这条路很快[3]。', entries);
    expect(r.sources).toEqual([expect.objectContaining({ n: 3, stake: true, weak: true })]);
  });

  it('does not mark a pessimistic official entry as weak', () => {
    const r = citedSources('失业率高[1]。', entries);
    expect(r.sources).toEqual([expect.objectContaining({ n: 1, dataType: '官方统计', weak: false })]);
  });
});

describe('decisionContext citation guidance', () => {
  it('tells the model to cite evidence with [编号] when evidence exists', () => {
    const prep: DecisionPrep = {
      kind: 'market', situationKnown: true, decisive: ['入门岗位占比'], evidence: entries.slice(0, 2), evidenceNote: '', analysis: '',
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    };
    const text = decisionContext(prep);
    expect(text).toContain('[2]');
    expect(text).toContain('写它的编号');
  });
});

describe('decision reply sources in chat', () => {
  it('saves the reply without the out-of-range marker and returns the two cited sources', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'market', situationKnown: true }) as any;
      if (kind === 'pulse') return answer({
        decisive: ['面向 0-2 年经验的岗位占比'],
        baseRate: { referenceClass: '同类应届生', rate: '未找到', source: '—' },
        evidence: [
          { claim: '入门岗位多', reality: '入门岗位占比 3.2%', source: '某招聘平台研究报告', date: recent, dataType: '大样本数据', stake: false, tilt: 'pessimistic' },
          { claim: '应届失业高', reality: '应届生失业率 18.9%', source: '国家统计局公告', date: recent, dataType: '官方统计', stake: false, tilt: 'pessimistic' },
        ],
      }) as any;
      if (kind === 'analysis') return answer({ notes: '分析' }) as any;
      return answer({ reply: '结论[1]，风险[2]，还有[7]。', proposals: [], lookups: [] }) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '统计硕士应届生做数据科学家前景怎么样？' })).body;
    spy.mockRestore();

    expect(sent.assistant.content).not.toContain('[7]');
    expect(sent.assistant.content).toContain('[1]');
    expect(sent.assistant.content).toContain('[2]');
    expect(sent.assistant.sources.map((s: any) => s.n)).toEqual([1, 2]);
    expect(sent.assistant.sources[0].source).toBe('某招聘平台研究报告');
    expect(sent.assistant.sources[1].source).toBe('国家统计局公告');

    const saved = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    expect(saved.messages.at(-1).content).not.toContain('[7]');
    expect(saved.messages.at(-1).sources.map((s: any) => s.n)).toEqual([1, 2]);
  });

  it('leaves a template index in a non-decision reply unchanged and returns no sources', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const kind = kindOf(req);
      if (kind === 'route') return answer({ kind: 'none', situationKnown: false }) as any;
      return answer({ reply: '第一项是 {{items[0]}}。', proposals: [], lookups: [] }) as any;
    });
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '帮我写一个列表模板' })).body;
    spy.mockRestore();

    expect(sent.assistant.content).toBe('第一项是 {{items[0]}}。');
    expect(sent.assistant.sources).toBeUndefined();
    const saved = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    expect(saved.messages.at(-1).content).toBe('第一项是 {{items[0]}}。');
    expect(saved.messages.at(-1).sources).toBeUndefined();
  });
});
