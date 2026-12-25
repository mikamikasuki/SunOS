import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { analyzeFirstPrinciples, firstPrinciplesMarkdown } from '../../apps/server/src/thinking/first-principles.js';
import { mapQuestion } from '../../apps/server/src/maps/first-principles.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// The first-principles agent (decompose → rebuild → review) and its three entry points: the map section, the
// 「/第一性原理」 chat command and the workflow node. The model is stubbed with vi.spyOn; each stub answers by the
// request's schema. No real model calls, and the database is an isolated throwaway one.

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_first_principles' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

// Spec change 2026-11-17: a 多学科透视 stage ('lenses') runs between decompose and rebuild.
// Spec change 2026-11-18: 本质拆解 stage ('essence'), between lenses and rebuild, only when a lens was kept.
// Spec change 2026-11-18: 理论检索 stage ('scout'), right after decompose; its schema has a candidates property.
type Kind = 'decompose' | 'scout' | 'lenses' | 'essence' | 'rebuild' | 'weigh' | 'review' | 'laws' | 'chat';
/** Which of the agent calls (three analysis stages, then the 六律 review), or a regular chat reply, a generate request is, by its schema. */
const kindOf = (schema: any): Kind => {
  const p = schema?.properties ?? {};
  if ('candidates' in p) return 'scout';
  if ('layers' in p && 'chain' in p) return 'essence';
  if ('fundamentals' in p) return 'decompose';
  if ('lenses' in p && 'crossLinks' in p) return 'lenses';
  // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call (ledger, effects, backToNeed), checked before 'rebuild'.
  if ('backToNeed' in p && !('rebuild' in p)) return 'weigh';
  if ('rebuild' in p) return 'rebuild';
  if ('downgrade' in p) return 'review';
  if ('checks' in p) return 'laws';
  return 'chat';
};
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

const DECOMPOSE = {
  goal: { win: '开店一年内累计经营利润为正', horizon: '一年', constraints: ['最多投入 20 万元'] },
  fundamentals: [
    { id: 'F1', truth: '咖啡店收入等于客流乘以客单价', kind: '经济与供需', whyBedrock: '收入的定义本身', evidence: '常识', confidence: '较确定' },
    { id: 'F2', truth: '房租按月固定支付，与销量无关', kind: '制度与规则', whyBedrock: '合同条款', evidence: '推理', confidence: '确定' },
    { id: 'F3', truth: '新店前几个月客流通常低于成熟期', kind: '人与行为', whyBedrock: '认知与习惯需要时间建立', evidence: '行业经验', confidence: '较确定' },
  ],
  quantities: [{ name: '月租金', value: '15000 元', source: '用户提供', status: '有出处' }],
  assumptions: [{ belief: '开店就能赚钱', origin: '类比', verdict: '取决于条件', reason: 'F1、F3', condition: '客流能覆盖固定成本' }],
};

const REBUILD = {
  rebuild: [
    { step: '固定成本每月约 1.5 万元', uses: ['F2', '月租金', 'F9', '不存在的量'], reasoning: '租金固定，不随销量下降' },
    { step: '需要稳定的日均客流才能覆盖成本', uses: ['F1'], reasoning: '收入等于客流乘以客单价' },
  ],
  conclusion: '在没有确定客流之前不应直接开店',
  nonConsensus: [{ option: '先用快闪摊位试卖', why: 'F3 说明新店需要时间，先试能降低固定成本', risk: '摊位收入不稳定' }],
  leverage: [{ lever: '客单价', effect: '客单价提高 10% 约抬高收入 10%' }],
  firstStep: '用两周在目标点位做客流计数，看日均人数是否超过盈亏线',
};

const REVIEW = {
  issues: [{ target: 'F1', problem: '客单价的水平没有出处', fix: '补充同类店铺的客单价数据' }],
  downgrade: ['F2'],
  unknowns: [{ question: '目标点位的日均客流', howToFind: '现场计数两周', wouldChange: '低于盈亏线则不开' }],
  confidence: '中',
  confidenceWhy: '客流数据尚未核实',
  verdict: '在没有确定客流之前不应直接开店',
};

const CHAT_REPLY = (reply: string) => ({ reply, proposals: [], lookups: [] });

type Override = Partial<Record<Kind, (opts: any) => any>>;
/** Stubs ai.generate: the default answer per call kind, with optional per-kind overrides (they may throw or return a promise). */
function stubAi(override: Override = {}, chatReply = '好的') {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (opts: any) => {
    const kind = kindOf(opts.schema);
    const custom = override[kind];
    if (custom) return custom(opts);
    if (kind === 'decompose') return wrap(structuredClone(DECOMPOSE));
    if (kind === 'scout') return wrap({ candidates: [] });
    if (kind === 'lenses') return wrap({ lenses: [], crossLinks: [] });
    // No lenses by default, so the essence stage does not run; this answer only covers an explicit override.
    if (kind === 'essence') return wrap({ surface: '', layers: [], chain: [], core: '', coreWhy: '', uses: [] });
    if (kind === 'rebuild') return wrap(structuredClone(REBUILD));
    // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call.
    if (kind === 'weigh') return wrap({ ledger: [], effects: [] });
    if (kind === 'review') return wrap(structuredClone(REVIEW));
    // 六律 review: nothing flagged by default.
    if (kind === 'laws') return wrap({ checks: [] });
    return wrap(CHAT_REPLY(chatReply));
  }) as any;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorCode = (body: any) => body?.code ?? body?.error?.code;

/** Polls GET /api/maps/:id until the first-principles run is no longer running (10 s at most). */
async function waitForMapFp(mapId: string, timeoutMs = 10_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await t.call('GET', `/api/maps/${mapId}`);
    const fp = res.body?.map?.meta?.firstPrinciples;
    if (fp && fp.status !== 'running') return fp;
    if (Date.now() > deadline) throw new Error(`map ${mapId} first-principles still running after ${timeoutMs}ms`);
    await sleep(50);
  }
}

async function createKnowledgeMap(title = '咖啡店') {
  const res = await t.call('POST', '/api/maps', { kind: 'knowledge', title, description: '开店要懂的底层原理' });
  expect(res.status).toBe(200);
  return res.body.map.id as string;
}

describe('analyzeFirstPrinciples', () => {
  it('runs decompose, rebuild and review with the principles lens, then the 六律 review, and returns the full result', async () => {
    const spy = stubAi();
    const fp = await analyzeFirstPrinciples(t.ctx.ai, { topic: '要不要开一家咖啡店', context: '测试上下文', feature: 'test.firstPrinciples' });

    const calls = spy.mock.calls.map((c) => c[0] as any);
    expect(calls.map((c) => kindOf(c.schema))).toEqual(['decompose', 'scout', 'lenses', 'rebuild', 'weigh', 'review', 'laws']);
    for (const c of calls) {
      // The three analysis stages reason through the principles lens; the 六律 reviewer runs without a lens so it does
      // not share the analysis's framing.
      expect(c.lens).toBe(kindOf(c.schema) === 'laws' ? 'none' : 'principles');
      expect(c.feature).toBe('test.firstPrinciples');
    }

    expect(fp.goal.win).toBe('开店一年内累计经营利润为正');
    expect(fp.fundamentals.map((f) => f.id)).toEqual(['F1', 'F2', 'F3']);
    expect(fp.fundamentals.every((f) => /^F\d+$/.test(f.id))).toBe(true);
    expect(fp.quantities).toHaveLength(1);
    expect(fp.assumptions).toHaveLength(1);
    expect(fp.rebuild).toHaveLength(2);
    expect(fp.conclusion).toBe(REBUILD.conclusion);
    expect(fp.firstStep).toBe(REBUILD.firstStep);
    expect(fp.review.verdict).toBe(REVIEW.verdict);
    expect(fp.review.confidence).toBe('中');
    expect(fp.review.unknowns).toHaveLength(1);
  });

  it('removes rebuild citations that match no fact or quantity, and keeps the known ones', async () => {
    stubAi();
    const fp = await analyzeFirstPrinciples(t.ctx.ai, { topic: '要不要开一家咖啡店', feature: 'test.firstPrinciples' });
    expect(fp.rebuild[0]!.uses).toEqual(['F2', '月租金']);
    expect(fp.rebuild[1]!.uses).toEqual(['F1']);
  });

  it('a fact the critic flags as an assumption is demoted to 待核实 with a note', async () => {
    stubAi();
    const fp = await analyzeFirstPrinciples(t.ctx.ai, { topic: '要不要开一家咖啡店', feature: 'test.firstPrinciples' });
    const f2 = fp.fundamentals.find((f) => f.id === 'F2')!;
    expect(f2.confidence).toBe('待核实');
    expect(f2.flagged).toEqual(expect.any(String));
    expect(f2.flagged!.length).toBeGreaterThan(0);
    const f1 = fp.fundamentals.find((f) => f.id === 'F1')!;
    expect(f1.confidence).toBe('较确定');
    expect(f1.flagged).toBeUndefined();
  });

  it('when the review call throws, the analysis still returns with confidence 中 and the verdict is the conclusion', async () => {
    stubAi({ review: () => { throw new Error('审查超时'); } });
    const fp = await analyzeFirstPrinciples(t.ctx.ai, { topic: '要不要开一家咖啡店', feature: 'test.firstPrinciples' });
    expect(fp.review.confidence).toBe('中');
    expect(fp.review.verdict).toBe(fp.conclusion);
    expect(fp.review.confidenceWhy).toBe('审查没有完成');
    expect(fp.review.issues).toEqual([]);
    expect(fp.fundamentals).toHaveLength(3);
  });

  it('when decompose returns no fundamentals it throws with a Chinese message', async () => {
    stubAi({ decompose: () => wrap({ ...structuredClone(DECOMPOSE), fundamentals: [] }) });
    await expect(analyzeFirstPrinciples(t.ctx.ai, { topic: '要不要开一家咖啡店', feature: 'test.firstPrinciples' })).rejects.toThrow(/没有得到可用的基本事实/);
  });

  it('firstPrinciplesMarkdown contains the conclusion, every fundamental and the first step', async () => {
    stubAi();
    const fp = await analyzeFirstPrinciples(t.ctx.ai, { topic: '要不要开一家咖啡店', feature: 'test.firstPrinciples' });
    const md = firstPrinciplesMarkdown(fp);
    expect(md).toContain('**结论**');
    for (const f of fp.fundamentals) expect(md).toContain(f.truth);
    expect(md).toContain('**先做这一步**');
  });
});

describe('map first-principles section', () => {
  it('POST starts a background run; GET shows fundamentals once it is done', async () => {
    stubAi();
    const id = await createKnowledgeMap();
    const started = await t.call('POST', `/api/maps/${id}/first-principles`, {});
    expect(started.status).toBe(200);
    expect(started.body.status).toBe('running');

    const fp = await waitForMapFp(id);
    expect(fp.status).toBe('done');
    expect(fp.fundamentals.length).toBeGreaterThan(0);
    expect(fp.fundamentals.map((f: any) => f.id)).toEqual(['F1', 'F2', 'F3']);
  }, 15_000);

  it('a second POST while the first is running gets 409 FP_RUNNING', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    stubAi({ decompose: async () => { await gate; return wrap(structuredClone(DECOMPOSE)); } });
    const id = await createKnowledgeMap('咖啡店并发');

    const first = await t.call('POST', `/api/maps/${id}/first-principles`, {});
    expect(first.status).toBe(200);
    const second = await t.call('POST', `/api/maps/${id}/first-principles`, {});
    expect(second.status).toBe(409);
    expect(errorCode(second.body)).toBe('FP_RUNNING');

    release();
    const fp = await waitForMapFp(id);
    expect(fp.status).toBe('done');
  }, 15_000);

  it('a failing model call ends in status failed with the error', async () => {
    stubAi({ decompose: () => { throw new Error('模型暂时不可用'); } });
    const id = await createKnowledgeMap('咖啡店失败');
    const started = await t.call('POST', `/api/maps/${id}/first-principles`, {});
    expect(started.status).toBe(200);

    const fp = await waitForMapFp(id);
    expect(fp.status).toBe('failed');
    expect(fp.error).toContain('模型暂时不可用');
  }, 15_000);

  it('an invest map is refused with FP_UNSUPPORTED', async () => {
    const { rows: [inserted] } = await t.db.query("INSERT INTO maps(kind,title) VALUES ('invest','投资测试地图') RETURNING id");
    const res = await t.call('POST', `/api/maps/${inserted.id}/first-principles`, {});
    expect(res.status).toBe(400);
    expect(errorCode(res.body)).toBe('FP_UNSUPPORTED');
  });

  it('mapQuestion for a knowledge map without an intent asks about 底层原理', () => {
    const q = mapQuestion({ title: '咖啡店', description: '', kind: 'knowledge', meta: {} });
    expect(q.topic).toContain('底层原理');
  });

  it('mapQuestion puts reality signals into the context as 硬数据', () => {
    const q = mapQuestion({
      title: '咖啡店', description: '', kind: 'knowledge',
      meta: { reality: { signals: [{ metric: '日均客流', value: '300 人', source: '街区统计', date: '2026-05' }] } },
    });
    expect(q.context).toContain('硬数据');
    expect(q.context).toContain('日均客流 300 人');
  });
});

describe('/第一性原理 chat command', () => {
  async function newConversation() {
    const res = await t.call('POST', '/api/chat/conversations', {});
    expect(res.status).toBe(200);
    return res.body.id as string;
  }

  it('runs only the three agent calls (no regular chat reply) and stores the result on the assistant message', async () => {
    const spy = stubAi();
    const conversationId = await newConversation();
    const sent = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: '/第一性原理 要不要开一家咖啡店', execution: 'review' });
    expect(sent.status).toBe(200);

    const kinds = spy.mock.calls.map((c) => kindOf((c[0] as any).schema));
    expect(kinds).toEqual(['decompose', 'scout', 'lenses', 'rebuild', 'weigh', 'review', 'laws']);
    expect(sent.body.assistant.content).toContain('**结论**');

    const conv = await t.call('GET', `/api/chat/conversations/${conversationId}`);
    const assistant = conv.body.messages.find((m: any) => m.id === sent.body.assistant.id);
    expect(assistant.role).toBe('assistant');
    expect(assistant.firstPrinciples).toBeDefined();
    expect(assistant.firstPrinciples.fundamentals.length).toBeGreaterThan(0);
  }, 20_000);

  it('a bare /第一性原理 analyses the previous question, which appears in the decompose prompt', async () => {
    const spy = stubAi({}, '这周要不要换工作，可以先聊一聊。');
    const conversationId = await newConversation();
    const earlier = '这周要不要换工作';
    const first = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: earlier, execution: 'review' });
    expect(first.status).toBe(200);

    spy.mockClear();
    const bare = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: '/第一性原理', execution: 'review' });
    expect(bare.status).toBe(200);
    const decompose = spy.mock.calls.map((c) => c[0] as any).find((c) => kindOf(c.schema) === 'decompose');
    expect(decompose).toBeDefined();
    expect(decompose.prompt).toContain(earlier);
    expect(bare.body.assistant.content).toContain('**结论**');
  }, 20_000);

  it('a conversation with only /第一性原理 gets the help text and no model call', async () => {
    const spy = stubAi();
    const conversationId = await newConversation();
    const sent = await t.call('POST', `/api/chat/conversations/${conversationId}/messages`, { content: '/第一性原理', execution: 'review' });
    expect(sent.status).toBe(200);
    expect(sent.body.assistant.content).toContain('请在命令后面写上要分析的问题');
    expect(spy).not.toHaveBeenCalled();
  });

  it('GET /api/chat/commands lists 第一性原理', async () => {
    const res = await t.call('GET', '/api/chat/commands');
    expect(res.status).toBe(200);
    expect(res.body.items.map((c: any) => c.name)).toContain('第一性原理');
  });
});

describe('first_principles workflow node', () => {
  const pos = { x: 0, y: 0 };
  const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    ({ id, type, name: id, position: pos, config, ...extra });
  const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

  it('the node catalog includes first_principles', async () => {
    const res = await t.call('GET', '/api/workflows/catalog');
    expect(res.status).toBe(200);
    expect(res.body.nodes.map((n: any) => n.type)).toContain('first_principles');
  });

  it('trigger → first_principles produces text, conclusion and firstStep outputs', async () => {
    const spy = stubAi();
    const created = await t.call('POST', '/api/workflows', {
      name: '第一性原理测试',
      graph: { nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('fp', 'first_principles', { question: '要不要开一家咖啡店' }, { name: '第一性原理' })], edges: [E('trigger', 'fp')] },
    });
    expect(created.status).toBe(200);

    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    expect(started.status).toBe(200);
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');

    const step = run.steps.find((s: any) => s.nodeId === 'fp');
    expect(step.status).toBe('succeeded');
    expect(step.output.text).toContain('**结论**');
    expect(step.output.conclusion).toBe(REVIEW.verdict);
    expect(step.output.firstStep).toBe(REBUILD.firstStep);
    expect(step.output.data.fundamentals).toHaveLength(3);
    expect(spy.mock.calls.map((c) => kindOf((c[0] as any).schema))).toEqual(['decompose', 'scout', 'lenses', 'rebuild', 'weigh', 'review', 'laws']);
  }, 20_000);

  it('an empty question fails with a clear message and makes no model call', async () => {
    const spy = stubAi();
    const created = await t.call('POST', '/api/workflows', {
      name: '第一性原理空问题',
      graph: { nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('fp', 'first_principles', { question: '   ' }, { name: '第一性原理' })], edges: [E('trigger', 'fp')] },
    });
    expect(created.status).toBe(200);

    const started = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    expect(started.status).toBe(200);
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('failed');
    // The engine records each step's readable error (codes are not stored on runs, as for every other step).
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('还没有写要分析的问题');
    expect(spy).not.toHaveBeenCalled();
  }, 20_000);
});
