import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Optional 须知 fields (prerequisites, timeline, askWho) and per-option reversibility must be requested in the
// overview schema without being required, and must be saved when the model fills them. The model is stubbed.
let t: TestApp;
let withExtras = true;
const json = (v: unknown) => ({ text: JSON.stringify(v), json: v, usage: { inputTokens: 5, outputTokens: 5, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const EXTRAS = {
  prerequisites: [{ item: '已满 18 岁', detail: '看身份证' }],
  timeline: [{ when: '每年 12 月', what: '申请截止' }],
  askWho: [{ who: '已入学的在读学生', ask: ['实际花费多少？'] }],
};

const OVERVIEW = {
  intent: 'decide', title: '选一所语言学校', oneLiner: '按费用和时长挑选', overview: '概述', whyLearn: '省钱', history: [], people: [],
  misconceptions: [], adjacent: [], glossary: [], frontier: [], starterQuestions: [],
  branches: [{ title: '学费与时长', summary: '看总费用', why: '决定预算', level: '入门' }, { title: '报名流程', summary: '看截止日', why: '避免错过', level: '入门' }],
  criteria: [{ name: '费用', weight: 5, why: '预算' }],
  options: [
    { name: '公立夜校', summary: 's', pros: ['便宜'], cons: ['班少'], cost: '2000 元', bestFor: '上班族', scores: [{ criterion: '费用', score: 5 }], reversibility: '退学只损失报名费' },
    { name: '私立密训', summary: 's', pros: ['快'], cons: ['贵'], cost: '20000 元', bestFor: '急需', scores: [{ criterion: '费用', score: 2 }] },
  ],
  steps: [{ title: '查截止日', detail: '官网公告', when: '今天' }],
  costs: [{ item: '学费', range: '2000-20000 元' }], risks: [{ risk: '被误导', mitigation: '看官方名单' }],
  resources: [], faq: [{ q: '多久', a: '3 个月' }], redFlags: [], sources: [],
};

function stub(req: any): any {
  const props = req.schema?.properties ?? {};
  if (props.recommended) return json({ summary: 's', recommended: '公立夜校', options: OVERVIEW.options, steps: OVERVIEW.steps, risks: OVERVIEW.risks });
  if (props.concepts) return json({ concepts: [{ ref: 'c1', parent: 'root', title: '概念甲', summary: 's', level: '入门' }], project: { title: '小实践', summary: 's' }, links: [] });
  if (props.paths) return json({ paths: [], prerequisites: [] });
  if (props.branches) return json(withExtras ? { ...OVERVIEW, ...EXTRAS, options: OVERVIEW.options } : OVERVIEW);
  throw new Error(`unexpected schema ${Object.keys(props).join(',')}`);
}

beforeAll(async () => {
  t = await setupTestApp();
}, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

beforeEach(() => {
  withExtras = true;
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

const allCalls = () => vi.mocked(t.ctx.ai.generate).mock.calls.map((c) => c[0] as any);
const overviewCalls = () => allCalls().filter((r) => r.schema?.properties?.branches);
const finished = (g: any) => g?.status === 'done' || g?.status === 'failed';

// The spy is reset before every test, so the overview request is captured here, right after generation.
let overviewRequest: any;

async function generateDecide(withWithExtras: boolean) {
  withExtras = withWithExtras;
  const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '选一所语言学校', intent: 'decide' });
  expect(res.status).toBe(200);
  const mapId = res.body.map.id as string;
  const done = await pollUntil(mapId, finished);
  overviewRequest = overviewCalls()[0];
  return { mapId, map: done.map };
}

describe('atlas need extras: overview schema for decide', () => {
  let mapId = '';

  it('the overview schema lists prerequisites, timeline and askWho as properties but not as required', async () => {
    ({ mapId } = await generateDecide(true));
    const first = overviewRequest;
    expect(first).toBeDefined();
    const props = first.schema.properties;
    expect(props).toHaveProperty('prerequisites');
    expect(props).toHaveProperty('timeline');
    expect(props).toHaveProperty('askWho');
    expect(first.schema.required).not.toContain('prerequisites');
    expect(first.schema.required).not.toContain('timeline');
    expect(first.schema.required).not.toContain('askWho');
  });

  it('the option items expose reversibility as a property that is not required', () => {
    const first = overviewRequest;
    const optionItems = first.schema.properties.options.items;
    expect(optionItems.properties).toHaveProperty('reversibility');
    expect(optionItems.required ?? []).not.toContain('reversibility');
  });

  it('the overview prompt mentions prerequisites, timeline, askWho and reversibility', () => {
    const first = overviewRequest;
    for (const word of ['prerequisites', 'timeline', 'askWho', 'reversibility']) expect(first.prompt).toContain(word);
  });

  it('saves the filled extras and per-option reversibility in meta.atlas', async () => {
    const map = (await t.call('GET', `/api/maps/${mapId}`)).body.map;
    expect(map.meta.generation.status).toBe('done');
    expect(map.meta.atlas.prerequisites).toEqual(EXTRAS.prerequisites);
    expect(map.meta.atlas.timeline).toEqual(EXTRAS.timeline);
    expect(map.meta.atlas.askWho).toEqual(EXTRAS.askWho);
    expect(map.meta.atlas.options[0].reversibility).toBe('退学只损失报名费');
  });
});

describe('atlas need extras: model omits the extras', () => {
  it('generation still succeeds and meta.atlas has no extra keys', async () => {
    const { map } = await generateDecide(false);
    expect(map.meta.generation.status).toBe('done');
    expect(map.meta.generation.error ?? null).toBeNull();
    expect(map.meta.atlas.prerequisites).toBeUndefined();
    expect(map.meta.atlas.timeline).toBeUndefined();
    expect(map.meta.atlas.askWho).toBeUndefined();
    expect(map.meta.atlas.options[1].reversibility).toBeUndefined();
  });
});

describe('atlas need extras: personalize schema', () => {
  it('the personalize request sends options items that include reversibility', async () => {
    const { mapId } = await generateDecide(true);
    const res = await t.call('POST', `/api/maps/${mapId}/personalize`, { answers: { 预算: '3000 元以内' } });
    expect(res.status).toBe(200);
    const call = allCalls().find((r) => r.schema?.properties?.recommended);
    expect(call).toBeDefined();
    expect(call.schema.properties.options.items.properties).toHaveProperty('reversibility');
  });
});
