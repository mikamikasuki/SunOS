import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Atlas needs: intent-aware generation, web research with fallback, and situation personalisation.
// The model is stubbed on the live AiService and answers by schema, like the real model would.
let t: TestApp;
let webFails = false;
let allFail = false;
const json = (v: unknown) => ({ text: JSON.stringify(v), json: v, usage: { inputTokens: 5, outputTokens: 5, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const DECIDE_ATLAS = {
  intent: 'decide', title: '家用投影仪怎么选', oneLiner: '按亮度、分辨率和预算挑一台', overview: '概述', whyLearn: '省钱', history: [], people: [],
  misconceptions: [], adjacent: [], glossary: [], frontier: [], starterQuestions: [],
  branches: [{ title: '参数与亮度', summary: '看流明和分辨率', why: '决定观感', level: '入门' }, { title: '购买渠道', summary: '官网与电商', why: '价格差', level: '入门' }, { title: '售后条款', summary: '保修政策', why: '避坑', level: '入门' }],
  criteria: [{ name: '亮度', weight: 5, why: '白天看得清' }, { name: '价格', weight: 4, why: '预算' }, { name: '便携', weight: 2, why: '是否搬动' }],
  options: [
    { name: 'DLP 短焦', summary: 's', pros: ['亮'], cons: ['贵'], cost: '3000-6000 元', bestFor: '客厅', scores: [{ criterion: '亮度', score: 5 }, { criterion: '价格', score: 2 }, { criterion: '便携', score: 3 }] },
    { name: 'LCD 入门', summary: 's', pros: ['便宜'], cons: ['偏暗'], cost: '1000-2000 元', bestFor: '卧室', scores: [{ criterion: '亮度', score: 2 }, { criterion: '价格', score: 5 }, { criterion: '便携', score: 4 }] },
    { name: '便携微投', summary: 's', pros: ['小'], cons: ['亮度低'], cost: '1500-3000 元', bestFor: '出差', scores: [{ criterion: '亮度', score: 3 }, { criterion: '价格', score: 3 }, { criterion: '便携', score: 5 }] },
  ],
  steps: [{ title: '确定房间尺寸', detail: '量墙面宽度', when: '今天' }, { title: '对比三款参数', detail: '看流明', when: '本周' }],
  costs: [{ item: '设备', range: '1000-6000 元' }], risks: [{ risk: '虚标流明', mitigation: '看 ANSI 测试数据' }],
  resources: [], faq: [{ q: '要多亮', a: '白天客厅 ≥ 500 ANSI 流明' }], redFlags: [], sources: [],
  sunLens: undefined,
};

const PERSONAL = {
  summary: '你的房间 15 平、预算 3000 元以内，推荐 LCD 入门机', recommended: 'LCD 入门',
  options: [{ name: 'LCD 入门', summary: '适合卧室', pros: ['便宜'], cons: ['偏暗'], cost: '1000-2000 元', bestFor: '小房间', scores: [{ criterion: '价格', score: 5 }] }, { name: '便携微投', summary: 's', pros: ['小'], cons: ['亮度低'], cost: '1500-3000 元', bestFor: '出差', scores: [{ criterion: '价格', score: 3 }] }],
  steps: [{ title: '在 618 前下单', detail: '等活动价', when: '一周内' }],
  risks: [{ risk: '小房间反光', mitigation: '选哑光幕布' }],
};

function stub(req: any): any {
  const props = req.schema?.properties ?? {};
  if (props.recommended) return json(PERSONAL);
  if (props.concepts) {
    return json({ concepts: [{ ref: 'c1', parent: 'root', title: '概念甲', summary: 's', level: '入门' }], project: { title: '小实践', summary: 's' }, links: [] });
  }
  if (props.paths) return json({ paths: [], prerequisites: [] });
  if (props.branches) {
    if (allFail || (req.web && webFails)) throw new Error('搜索服务超时');
    return json(DECIDE_ATLAS);
  }
  throw new Error(`unexpected schema ${Object.keys(props).join(',')}`);
}

beforeAll(async () => {
  t = await setupTestApp();
}, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

beforeEach(() => {
  webFails = false;
  allFail = false;
  vi.restoreAllMocks();
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => stub(req) as any);
});

async function pollUntil(mapId: string, done: (generation: any) => boolean, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await t.call('GET', `/api/maps/${mapId}`);
    const generation = res.body.map.meta.generation;
    if (done(generation)) return res.body;
    if (Date.now() > deadline) throw new Error(`atlas still ${JSON.stringify(generation)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const atlasCalls = () => vi.mocked(t.ctx.ai.generate).mock.calls.map((c) => c[0] as any).filter((r) => r.schema?.properties?.branches);

describe('atlas intents: decide', () => {
  let mapId = '';

  it('POST /api/maps/generate with intent decide and web true starts at once and the first stage asks for web', async () => {
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '选一台家用投影仪', intent: 'decide', web: true });
    expect(res.status).toBe(200);
    mapId = res.body.map.id;
    expect(res.body.map.meta.generation.status).toBe('running');
    expect(res.body.map.meta.intent).toBe('decide');
    await pollUntil(mapId, (g) => g?.status === 'done' || g?.status === 'failed');
    const first = atlasCalls()[0];
    expect(first.web).toEqual({ maxTurns: 12 });
  });

  it('the decide atlas keeps criteria, options with scores, steps and costs', async () => {
    const map = (await t.call('GET', `/api/maps/${mapId}`)).body.map;
    expect(map.meta.generation.status).toBe('done');
    expect(map.meta.atlas.intent).toBe('decide');
    expect(map.meta.atlas.criteria).toHaveLength(3);
    expect(map.meta.atlas.options).toHaveLength(3);
    expect(map.meta.atlas.steps).toHaveLength(2);
    expect(map.meta.atlas.costs[0].item).toBe('设备');
  });

  it('option scores reference criteria names that exist in criteria', async () => {
    const map = (await t.call('GET', `/api/maps/${mapId}`)).body.map;
    const names = new Set(map.meta.atlas.criteria.map((c: any) => c.name));
    for (const o of map.meta.atlas.options) for (const s of o.scores) expect(names.has(s.criterion)).toBe(true);
  });

  it('the paths stage is skipped for decide', async () => {
    const map = (await t.call('GET', `/api/maps/${mapId}`)).body.map;
    expect(map.meta.atlas.paths).toBeUndefined();
    const pathCalls = vi.mocked(t.ctx.ai.generate).mock.calls.filter((c) => (c[0] as any).schema?.properties?.paths);
    expect(pathCalls).toHaveLength(0);
  });

  it('POST /api/maps/:id/personalize replaces options, steps and risks and stores the personal answer', async () => {
    const answers = { 预算: '3000 元以内', 房间: '15 平，白天有阳光' };
    const res = await t.call('POST', `/api/maps/${mapId}/personalize`, { answers });
    expect(res.status).toBe(200);
    const map = (await t.call('GET', `/api/maps/${mapId}`)).body.map;
    expect(map.meta.atlas.options.map((o: any) => o.name)).toEqual(['LCD 入门', '便携微投']);
    expect(map.meta.atlas.steps[0].title).toBe('在 618 前下单');
    expect(map.meta.atlas.risks[0].risk).toBe('小房间反光');
    expect(map.meta.atlas.personal).toMatchObject({ answers, recommended: 'LCD 入门' });
    expect(map.meta.atlas.personal.summary).toContain('15 平');
  });

  it('personalize sends the user answers to the model', async () => {
    await t.call('POST', `/api/maps/${mapId}/personalize`, { answers: { 预算: '3000 元以内' } });
    const call = vi.mocked(t.ctx.ai.generate).mock.calls.map((c) => c[0] as any).find((r) => r.schema?.properties?.recommended);
    expect(call.prompt).toContain('预算：3000 元以内');
  });
});

describe('atlas intents: web failure', () => {
  it('marks generation failed when the web call throws without making a fallback call', async () => {
    webFails = true;
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '办一张信用卡', intent: 'decide', web: true });
    expect(res.status).toBe(200);
    const mapId = res.body.map.id;
    const done = await pollUntil(mapId, (g) => g?.status === 'done' || g?.status === 'failed');
    expect(done.map.meta.generation.status).toBe('failed');
    expect(done.map.meta.generation.error).toContain('搜索服务超时');
    const calls = atlasCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].web).toEqual({ maxTurns: 12 });
  });

  it('without web, a failing atlas call marks the map failed and does not fall back to a second call', async () => {
    allFail = true;
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '学习陶艺', intent: 'learn', web: false });
    const mapId = res.body.map.id;
    const done = await pollUntil(mapId, (g) => g?.status === 'failed' || g?.status === 'done');
    expect(done.map.meta.generation.status).toBe('failed');
    expect(done.map.meta.generation.error).toContain('搜索服务超时');
    expect(atlasCalls()).toHaveLength(1);
  });
});
