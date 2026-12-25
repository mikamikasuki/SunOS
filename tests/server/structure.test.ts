import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { analyzeStructure, numberElements, settleShifts, structureMarkdown, type Element } from '../../apps/server/src/thinking/structure.js';
import { setupTestApp, type TestApp } from './helpers.js';

// The structure agent (elements → shifts → six-law review), its numbering and citation rules, the Markdown reply, and
// the 「/结构分析」 chat command. The model is stubbed with vi.spyOn; each stub answers by the request's schema. No real
// model calls, and the database is an isolated throwaway one.

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_structure' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

type Kind = 'elements' | 'shifts' | 'audit' | 'chat';
/** Which structure call (elements, shifts, the 六律 audit) or a regular chat reply a generate request is, by its schema. */
const kindOf = (schema: any): Kind => {
  const p = schema?.properties ?? {};
  if ('elements' in p) return 'elements';
  if ('shifts' in p) return 'shifts';
  if ('checks' in p) return 'audit';
  return 'chat';
};
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

const ELEMENTS = {
  elements: [
    { kind: '参与者', name: '平台', detail: '想扩大份额，激励是拉新', evidence: '公开财报', inferred: false },
    { kind: '参与者', name: '初级程序员', detail: '岗位需求正在收缩', evidence: '招聘数据', inferred: false },
    { kind: '规则', name: '数据合规', detail: '限制训练数据的使用', evidence: '监管文件', inferred: false },
    { kind: '成本曲线', name: 'AI 生成代码', detail: '单位成本在下降，速度很快', evidence: '', inferred: true },
    { kind: '资本', name: '工具公司融资', detail: '资金流向代码助手', evidence: '融资公告', inferred: false },
    { kind: '人群与需求', name: '入门开发者', detail: '入门人数在减少', evidence: '调查报告', inferred: false },
  ],
};

const SHIFTS = {
  shifts: [
    { change: '入门岗位的日常编码工作被工具替代', winners: '平台与工具公司', losers: '初级程序员', horizon: '1-2 年', uses: ['C1', 'p1', 'A2'] },
    { change: '团队转而要求会审查 AI 产出的人', winners: '有经验的工程师', losers: '只会写基础代码的人', horizon: '2-3 年', uses: ['c1', ' K1 '] },
  ],
  forYou: '如果你是初级程序员，应当向审查与集成方向靠近。',
  move: '本周找一个真实项目，练习审查一段 AI 生成的代码。',
};

const AUDIT = { checks: [] };

type Override = Partial<Record<Kind, (opts: any) => any>>;
/** Stubs ai.generate: the default answer per call kind, with optional per-kind overrides (they may throw or return a promise). */
function stubAi(override: Override = {}, chatReply = '好的') {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (opts: any) => {
    const kind = kindOf(opts.schema);
    const custom = override[kind];
    if (custom) return custom(opts);
    if (kind === 'elements') return wrap(structuredClone(ELEMENTS));
    if (kind === 'shifts') return wrap(structuredClone(SHIFTS));
    if (kind === 'audit') return wrap(structuredClone(AUDIT));
    return wrap({ reply: chatReply, proposals: [], lookups: [] });
  }) as any;
}

const el = (id: string, kind: Element['kind'], name = 'n'): Element =>
  ({ id, kind, name, detail: '', evidence: 'e', inferred: false });

describe('numberElements', () => {
  it('numbers elements by kind (A, R, C, K, P) regardless of input order', () => {
    const out = numberElements({
      elements: [
        { kind: '人群与需求', name: '用户', detail: 'd', evidence: 'e', inferred: false },
        { kind: '参与者', name: '甲', detail: 'd', evidence: 'e', inferred: false },
        { kind: '规则', name: '法规', detail: 'd', evidence: 'e', inferred: false },
        { kind: '成本曲线', name: '成本', detail: 'd', evidence: 'e', inferred: false },
        { kind: '资本', name: '资金', detail: 'd', evidence: 'e', inferred: false },
        { kind: '参与者', name: '乙', detail: 'd', evidence: 'e', inferred: false },
      ],
    });
    expect(out.map((e) => [e.id, e.kind, e.name])).toEqual([
      ['P1', '人群与需求', '用户'],
      ['A1', '参与者', '甲'],
      ['R1', '规则', '法规'],
      ['C1', '成本曲线', '成本'],
      ['K1', '资本', '资金'],
      ['A2', '参与者', '乙'],
    ]);
  });

  it('drops unknown kinds and nameless items', () => {
    const out = numberElements({
      elements: [
        { kind: '天气', name: '下雨', detail: 'd', evidence: 'e', inferred: false },
        { kind: '参与者', name: '   ', detail: 'd', evidence: 'e', inferred: false },
        { kind: '参与者', detail: 'd', evidence: 'e', inferred: false },
        { kind: '规则', name: '法规', detail: 'd', evidence: 'e', inferred: false },
      ],
    });
    expect(out.map((e) => e.id)).toEqual(['R1']);
  });

  it('keeps at most 16 elements', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ kind: '参与者', name: `参与者${i}`, detail: 'd', evidence: 'e', inferred: false }));
    const out = numberElements({ elements: many });
    expect(out).toHaveLength(16);
    expect(out[15]!.id).toBe('A16');
  });

  it('an element with no evidence is marked inferred, even if the model did not say so', () => {
    const [e] = numberElements({ elements: [{ kind: '规则', name: '法规', detail: 'd', evidence: '   ', inferred: false }] });
    expect(e!.inferred).toBe(true);
    expect(e!.evidence).toBe('');
  });

  it('clips name to 40, detail to 300 and evidence to 200 characters', () => {
    const [e] = numberElements({ elements: [{ kind: '规则', name: 'n'.repeat(60), detail: 'd'.repeat(400), evidence: 'v'.repeat(300), inferred: false }] });
    expect(e!.name).toHaveLength(40);
    expect(e!.detail).toHaveLength(300);
    expect(e!.evidence).toHaveLength(200);
    expect(e!.inferred).toBe(false);
  });

  it('returns an empty list for malformed input', () => {
    expect(numberElements(null)).toEqual([]);
    expect(numberElements({ elements: 'nope' })).toEqual([]);
  });
});

describe('settleShifts', () => {
  const elements = [el('A1', '参与者'), el('A2', '参与者'), el('R1', '规则'), el('C1', '成本曲线'), el('K1', '资本')];

  it('keeps shifts that cite an existing id, case-insensitively and ignoring surrounding spaces', () => {
    const { shifts, dropped } = settleShifts({
      shifts: [{ change: '变化一', winners: '甲', losers: '乙', horizon: '1 年', uses: ['c1', ' K1 '] }],
    }, elements);
    expect(dropped).toBe(0);
    expect(shifts).toHaveLength(1);
    expect(shifts[0]!.uses).toEqual(['C1', 'K1']);
  });

  it('removes unknown ids from uses and dedupes the rest', () => {
    const { shifts } = settleShifts({
      shifts: [{ change: '变化', winners: '甲', losers: '乙', horizon: '1 年', uses: ['A1', 'a1', 'ZZ9', 'R1', 'R1'] }],
    }, elements);
    expect(shifts[0]!.uses).toEqual(['A1', 'R1']);
  });

  it('drops a shift with no valid id, or with an empty change, and counts it in dropped', () => {
    const { shifts, dropped } = settleShifts({
      shifts: [
        { change: '只引用了不存在的要素', winners: '', losers: '', horizon: '', uses: ['Q9'] },
        { change: '', winners: '', losers: '', horizon: '', uses: ['A1'] },
        { change: '有效', winners: '', losers: '', horizon: '', uses: ['A1'] },
      ],
    }, elements);
    expect(dropped).toBe(2);
    expect(shifts.map((s) => s.change)).toEqual(['有效']);
  });

  it('considers at most 6 shifts', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ change: `变化${i}`, winners: '', losers: '', horizon: '', uses: ['A1'] }));
    const { shifts, dropped } = settleShifts({ shifts: many }, elements);
    expect(shifts).toHaveLength(6);
    expect(dropped).toBe(0);
  });

  it('returns nothing for malformed input', () => {
    expect(settleShifts(undefined, elements)).toEqual({ shifts: [], dropped: 0 });
  });
});

describe('analyzeStructure', () => {
  it('runs elements and shifts with the principles lens, then the six-law audit with lens none, and returns the full result', async () => {
    const spy = stubAi();
    const r = await analyzeStructure(t.ctx.ai, { topic: 'AI 编程工具对初级程序员岗位的影响', context: '测试上下文', feature: 'test.structure' });

    const calls = spy.mock.calls.map((c) => c[0] as any);
    expect(calls.map((c) => kindOf(c.schema))).toEqual(['elements', 'shifts', 'audit']);
    expect(calls[0].lens).toBe('principles');
    expect(calls[1].lens).toBe('principles');
    expect(calls[2].lens).toBe('none');
    for (const c of calls) expect(c.feature).toBe('test.structure');

    expect(r.topic).toBe('AI 编程工具对初级程序员岗位的影响');
    expect(r.elements.map((e) => e.id)).toEqual(['A1', 'A2', 'R1', 'C1', 'K1', 'P1']);
    expect(r.elements.find((e) => e.id === 'C1')!.inferred).toBe(true);
    expect(r.shifts).toHaveLength(2);
    expect(r.shifts[0]!.uses).toEqual(['C1', 'P1', 'A2']);
    expect(r.shifts[1]!.uses).toEqual(['C1', 'K1']);
    expect(r.dropped).toBe(0);
    expect(r.forYou).toBe(SHIFTS.forYou);
    expect(r.move).toBe(SHIFTS.move);
    expect(r.lawChecks).toEqual([]);
  });

  it('throws STRUCTURE_EMPTY when fewer than 3 elements survive', async () => {
    stubAi({ elements: () => wrap({ elements: [{ kind: '规则', name: '法规', detail: 'd', evidence: 'e', inferred: false }, { kind: '资本', name: '', detail: 'd', evidence: 'e', inferred: false }, { kind: '参与者', name: '甲', detail: 'd', evidence: 'e', inferred: false }] }) });
    await expect(analyzeStructure(t.ctx.ai, { topic: '问题', feature: 'test.structure' })).rejects.toMatchObject({ code: 'STRUCTURE_EMPTY' });
  });

  it('an audit failure does not fail the analysis; lawChecks is absent', async () => {
    stubAi({ audit: () => { throw new Error('审查超时'); } });
    const r = await analyzeStructure(t.ctx.ai, { topic: '问题', feature: 'test.structure' });
    expect(r.shifts).toHaveLength(2);
    expect(r.elements).toHaveLength(6);
    expect('lawChecks' in r).toBe(false);
  });
});

describe('structureMarkdown', () => {
  it('contains the shifts with their change and uses, the implication, the move and elements grouped by kind', async () => {
    stubAi();
    const r = await analyzeStructure(t.ctx.ai, { topic: '问题', feature: 'test.structure' });
    const md = structureMarkdown(r);
    expect(md).toContain('结构性变化');
    for (const s of r.shifts) {
      expect(md).toContain(s.change);
      expect(md).toContain(s.uses.join('、'));
    }
    expect(md).toContain('对你意味着');
    expect(md).toContain(r.forYou);
    expect(md).toContain(r.move);
    expect(md).toContain('参与者：A1 平台');
    expect(md).toContain('规则：R1 数据合规');
    expect(md).toContain('C1 AI 生成代码（推断）');
  });

  it('mentions dropped shifts only when dropped is above zero', () => {
    const base = {
      topic: '问题', at: '', elements: [el('A1', '参与者', '甲')], shifts: [{ change: '变化', winners: '甲', losers: '乙', horizon: '1 年', uses: ['A1'] }],
      forYou: '对你', move: '动作', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    };
    expect(structureMarkdown({ ...base, dropped: 0 })).not.toContain('没有对应到结构要素');
    expect(structureMarkdown({ ...base, dropped: 2 })).toContain('有 2 条推演没有对应到结构要素，已去掉。');
  });
});

describe('/结构分析 chat command', () => {
  async function newConversation() {
    const res = await t.call('POST', '/api/chat/conversations', {});
    expect(res.status).toBe(200);
    return res.body.id as string;
  }

  it('runs only the structure calls and the audit (no regular chat reply) and returns the markdown', async () => {
    const spy = stubAi();
    const conversationId = await newConversation();
    const sent = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: '/结构分析 AI 编程工具对初级程序员岗位的影响', execution: 'review' });
    expect(sent.status).toBe(200);

    const kinds = spy.mock.calls.map((c) => kindOf((c[0] as any).schema));
    expect(kinds).toEqual(['elements', 'shifts', 'audit']);
    expect(sent.body.assistant.content).toContain('结构性变化');
  }, 20_000);

  it('a bare /结构分析 with no earlier user message asks for a topic and makes no model call', async () => {
    const spy = stubAi();
    const conversationId = await newConversation();
    const sent = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: '/结构分析', execution: 'review' });
    expect(sent.status).toBe(200);
    expect(sent.body.assistant.content).toContain('请在命令后面写上要分析的话题');
    expect(spy).not.toHaveBeenCalled();
  });

  it('a bare /结构分析 after an ordinary message analyses that earlier message', async () => {
    const spy = stubAi({}, '这个问题可以先聊一聊。');
    const conversationId = await newConversation();
    const earlier = '远程办公会不会让城市房价下跌';
    const first = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: earlier, execution: 'review' });
    expect(first.status).toBe(200);

    spy.mockClear();
    const bare = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: '/结构分析', execution: 'review' });
    expect(bare.status).toBe(200);
    const elementsCall = spy.mock.calls.map((c) => c[0] as any).find((c) => kindOf(c.schema) === 'elements');
    expect(elementsCall).toBeDefined();
    expect(elementsCall.prompt).toContain(earlier);
    expect(bare.body.assistant.content).toContain('结构性变化');
  }, 20_000);
});
