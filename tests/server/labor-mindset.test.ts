import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { laborLenses, laborMindsetSchema, laborTraits, settleLaborMindset, simulateLaborMindset } from '../../apps/server/src/thinking/labor-mindset.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 反面教材：力工思维推演. Pure settlement rules, the simulation with a stubbed model, the map API and the generation
// steps of life and exploration maps. No real model calls; the database is an isolated throwaway one.

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

const GOOD = (): any => ({
  choice: '继续去工地做日结，哪天给钱多就去哪天',
  reasoning: '日结当天到手，心里踏实；身边的老乡都这么干，学东西要花钱还不一定有用。',
  traits: [
    { id: 'daily-wage', how: '只比较哪边日薪高 50 元' },
    { id: 'herd', how: '老乡去哪就跟着去哪' },
    { id: 'avoid-learning', how: '觉得考证是浪费时间' },
  ],
  horizons: {
    y1: { outcome: '收入和今年差不多，没有新技能', evidence: [] },
    y3: { outcome: '日薪估计不涨反降，年纪大了活变少', evidence: [1] },
    y5: { outcome: '收入约 30% 下滑，身体有劳损', evidence: [] },
  },
  betterChoice: '用半年业余时间考电工证，转到持证上岗的岗位',
  mistakes: [
    { lens: '供需', what: '普工岗位供给过剩，价格被压到底' },
    { lens: '复利', what: '技能不积累，每年从零开始' },
    { lens: '杠杆', what: '只有自己的体力和时间一种投入' },
    { lens: '信息差', what: '不知道持证岗位缺人、工资更高' },
  ],
  lesson: '只看今天到手多少，会让你一直待在最挤的地方。',
});
const Q = '要不要继续做日结';

describe('the trait list', () => {
  it('has unique ids, each with a pattern, a reason and a source, and covers the patterns the card is about', () => {
    const ids = laborTraits.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(laborTraits.length).toBeGreaterThanOrEqual(10);
    for (const t of laborTraits) for (const k of ['name', 'pattern', 'why', 'source'] as const) expect(t[k].length).toBeGreaterThan(1);
    const names = laborTraits.map((t) => t.name).join('、');
    for (const n of ['只靠吃苦', '刻舟求剑', '纯路径依赖', '供大于求', '日薪', '时间体力换钱', '不积累资产', '从众', '回避学习', '勤奋当策略']) expect(names).toContain(n);
  });

  it('the schema only accepts trait ids from the list and the four lenses', () => {
    const traitEnum = (laborMindsetSchema.properties.traits as any).items.properties.id.enum;
    expect(traitEnum).toEqual(laborTraits.map((t) => t.id));
    expect((laborMindsetSchema.properties.mistakes as any).items.properties.lens.enum).toEqual(['供需', '复利', '杠杆', '信息差']);
    expect(laborMindsetSchema.required).toEqual(expect.arrayContaining(['choice', 'reasoning', 'traits', 'horizons', 'betterChoice', 'mistakes', 'lesson']));
  });
});

describe('settleLaborMindset', () => {
  it('accepts a complete simulation and fills trait names and lens order', () => {
    const r = settleLaborMindset(GOOD(), Q, 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.question).toBe(Q);
    expect(r.value.traits.map((t) => t.name)).toEqual(['只看眼前日薪', '从众', '回避学习和信息差']);
    expect(r.value.mistakes.map((m) => m.lens)).toEqual([...laborLenses]);
  });

  it('drops unknown and repeated trait ids, and rejects when fewer than two remain', () => {
    const raw = GOOD();
    raw.traits = [{ id: 'daily-wage', how: 'a' }, { id: 'daily-wage', how: 'b' }, { id: 'made-up', how: 'c' }];
    const r = settleLaborMindset(raw, Q, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toContain('两条');
    const ok = GOOD(); ok.traits.push({ id: 'made-up', how: 'x' });
    const s = settleLaborMindset(ok, Q, 0);
    expect(s.ok && s.value.traits.map((t) => t.id)).toEqual(['daily-wage', 'herd', 'avoid-learning']);
  });

  it('a trait without how it shows up here does not count', () => {
    const raw = GOOD();
    raw.traits = [{ id: 'daily-wage', how: '' }, { id: 'herd', how: '跟着老乡' }];
    expect(settleLaborMindset(raw, Q, 0).ok).toBe(false);
  });

  it('requires all three horizons', () => {
    for (const key of ['y1', 'y3', 'y5']) {
      const raw = GOOD(); raw.horizons[key].outcome = ' ';
      const r = settleLaborMindset(raw, Q, 0);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.problem).toContain(`${key.slice(1)} 年`);
    }
  });

  it('requires every one of 供需、复利、杠杆、信息差 and names the missing ones', () => {
    const raw = GOOD();
    raw.mistakes = raw.mistakes.filter((m: any) => m.lens !== '杠杆' && m.lens !== '信息差');
    raw.mistakes.push({ lens: '运气', what: '不算' });
    const r = settleLaborMindset(raw, Q, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.problem).toContain('杠杆'); expect(r.problem).toContain('信息差'); }
  });

  it('requires a choice, reasoning, a better choice and a lesson', () => {
    for (const k of ['choice', 'reasoning', 'betterChoice', 'lesson']) {
      const raw = GOOD(); raw[k] = '';
      expect(settleLaborMindset(raw, Q, 0).ok).toBe(false);
    }
  });

  it('keeps only citations to evidence that exists and marks figures without evidence as estimated', () => {
    const raw = GOOD();
    raw.horizons.y1 = { outcome: '月收入 6000 元', evidence: [1, 5, 0, 1.5, '1'] };
    const r = settleLaborMindset(raw, Q, 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.horizons.y1).toEqual({ outcome: '月收入 6000 元', evidence: [1], estimated: false });
    // y3 cites [1] but there is no evidence list at all here.
    const none = settleLaborMindset(GOOD(), Q, 0);
    expect(none.ok && none.value.horizons.y3.evidence).toEqual([]);
    // 「约 30%」 without evidence is an estimate; text without figures is not.
    expect(none.ok && none.value.horizons.y5.estimated).toBe(true);
    expect(none.ok && none.value.horizons.y1.estimated).toBe(false);
  });

  it('rejects wording that mocks people instead of the way of thinking', () => {
    for (const word of ['苦力命', '活该', '低端人口']) {
      const raw = GOOD(); raw.lesson = `这种人${word}`;
      const r = settleLaborMindset(raw, Q, 0);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.problem).toContain('思维方式');
    }
  });
});

describe('simulateLaborMindset with a stubbed model', () => {
  const fakeAi = (impl: (req: any) => any) => ({ generate: vi.fn(async (req: any) => impl(req)) }) as any;

  it('sends the trait list, numbered evidence and the no-made-up-numbers rule, and returns the settled result', async () => {
    const ai = fakeAi(() => wrap(GOOD()));
    const r = await simulateLaborMindset(ai, { question: Q, context: '35 岁，做了十年', evidence: ['普工日薪：200 元（某平台，2026-05）'], feature: 'maps', model: { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' } as any });
    const req = ai.generate.mock.calls[0][0];
    expect(req.schema).toBe(laborMindsetSchema);
    expect(req.lens).toBe('none');
    expect(req.model).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' });
    for (const t of laborTraits) expect(req.system).toContain(t.id);
    expect(req.system).toContain('不是职业');
    expect(req.system).toContain('估计');
    expect(req.prompt).toContain('1. 普工日薪：200 元');
    expect(req.prompt).toContain('35 岁');
    expect(r.horizons.y3.evidence).toEqual([1]);
    expect(r.usage).toMatchObject({ inputTokens: 1, outputTokens: 1 });
  });

  it('without evidence, the prompt says every figure must be marked as an estimate', async () => {
    const ai = fakeAi(() => wrap(GOOD()));
    await simulateLaborMindset(ai, { question: Q, feature: 'maps' });
    expect(ai.generate.mock.calls[0][0].prompt).toContain('都要写明「估计」');
  });

  it('a rejected result gets one retry with the reason', async () => {
    let n = 0;
    const ai = fakeAi(() => { n++; const g = GOOD(); if (n === 1) g.mistakes = []; return wrap(g); });
    const r = await simulateLaborMindset(ai, { question: Q, feature: 'maps' });
    expect(ai.generate).toHaveBeenCalledTimes(2);
    expect(ai.generate.mock.calls[1][0].prompt).toContain('上一次的推演不合格');
    expect(r.choice).toBe(GOOD().choice);
  });

  it('a failed call gets the second attempt; two rejections throw LABOR_MINDSET_INVALID', async () => {
    let n = 0;
    const ok = await simulateLaborMindset(fakeAi(() => { if (n++ === 0) throw new Error('cli ended in a tool call'); return wrap(GOOD()); }), { question: Q, feature: 'maps' });
    expect(ok.choice).toBeTruthy();
    const bad = GOOD(); bad.traits = [];
    await expect(simulateLaborMindset(fakeAi(() => wrap(bad)), { question: Q, feature: 'maps' })).rejects.toMatchObject({ code: 'LABOR_MINDSET_INVALID' });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The map API and the generation steps.
// ---------------------------------------------------------------------------------------------------------------------
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_labor' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

const isLabor = (req: any) => 'betterChoice' in (req.schema?.properties ?? {});
const poll = async (id: string) => {
  for (let i = 0; i < 400; i++) {
    const d = (await t.call('GET', `/api/maps/${id}`)).body;
    if (['done', 'failed'].includes(d.map.meta.generation?.status)) return d;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('generation did not finish');
};

describe('POST /api/maps/:id/labor-mindset', () => {
  it('stores the simulation with the evidence list in meta.laborMindset', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => (isLabor(req) ? wrap(GOOD()) : wrap({})) as any);
    const id = (await t.call('POST', '/api/maps', { kind: 'knowledge', title: '要不要继续做日结', description: '' })).body.map.id;
    await t.db.query("UPDATE maps SET meta = jsonb_set(meta, '{reality}', $2::jsonb) WHERE id=$1", [id, JSON.stringify({ signals: [{ metric: '普工日薪', value: '200 元', source: '某平台', date: '2026-05' }] })]);
    const res = await t.call('POST', `/api/maps/${id}/labor-mindset`, {});
    expect(res.status).toBe(200);
    expect(res.body.evidenceList[0]).toContain('普工日薪');
    expect(res.body.horizons.y3.evidence).toEqual([1]);
    const loaded = await t.call('GET', `/api/maps/${id}`);
    expect(loaded.body.map.meta.laborMindset).toEqual(res.body);
  });

  it('mind maps are refused with 400, unknown maps 404, and an invalid result is 502', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => wrap({ choice: '' }) as any);
    const mind = (await t.call('POST', '/api/maps', { kind: 'mind', title: '随想' })).body.map.id;
    expect((await t.call('POST', `/api/maps/${mind}/labor-mindset`, {})).status).toBe(400);
    expect((await t.call('POST', '/api/maps/00000000-0000-4000-8000-000000000000/labor-mindset', {})).status).toBe(404);
    const id = (await t.call('POST', '/api/maps', { kind: 'knowledge', title: '换工作' })).body.map.id;
    const bad = await t.call('POST', `/api/maps/${id}/labor-mindset`, {});
    expect(bad.status).toBe(502);
  });
});

describe('generation', () => {
  it('a life map gets the card after its overview, with the overview in the prompt', async () => {
    const calls: any[] = [];
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      calls.push(req);
      if (isLabor(req)) return wrap(GOOD()) as any;
      if (req.schema?.properties?.nodes) return wrap({ title: '转行', nodes: [{ ref: 'a', parent: 'root', kind: 'area', title: '职业' }] }) as any;
      return wrap({ situation: '在工地做了十年', coreProblem: '普工供给过剩', paths: [{ name: '考电工证', summary: '', reality: '', fits: '', cost: '', odds: '中' }], decisions: [], priorities: [], firstWeek: [], risks: [], signals: [] }) as any;
    });
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '35 岁还要不要继续做日结' })).body.map.id);
    expect(d.map.meta.generation.status).toBe('done');
    expect(d.map.meta.laborMindset.choice).toBe(GOOD().choice);
    expect(d.map.meta.laborMindset.mistakes).toHaveLength(4);
    const labor = calls.find(isLabor);
    expect(labor.prompt).toContain('普工供给过剩');
    expect(labor.prompt).toContain('考电工证');
    expect(labor.feature).toBe('maps.plan');
  });

  it('an exploration map gets the card alongside its branches', async () => {
    const calls: any[] = [];
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      calls.push(req);
      if (isLabor(req)) return wrap(GOOD()) as any;
      if (req.schema?.properties?.branches) return wrap({ title: '做日结还是学手艺', oneLiner: '一句话', overview: '**现在先做的三件事**', intent: 'decide', domain: 'career', branches: [{ title: '收入', summary: '比较' }] }) as any;
      if (req.schema?.properties?.concepts) return wrap({ concepts: [{ ref: 'c', parent: 'root', title: '日薪对比' }] }) as any;
      return wrap({}) as any;
    });
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '做日结还是学手艺', depth: 'standard' })).body.map.id);
    expect(d.map.meta.generation.status).toBe('done');
    expect(d.map.meta.laborMindset.choice).toBe(GOOD().choice);
    expect(calls.filter(isLabor)).toHaveLength(1);
    expect(calls.find(isLabor).prompt).toContain('现在先做的三件事');
  });

  it('a failed simulation is kept on the card and the map still finishes without a generation error', async () => {
    vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (isLabor(req)) throw new Error('模型不可用');
      if (req.schema?.properties?.nodes) return wrap({ title: '减重', nodes: [{ ref: 'a', parent: 'root', kind: 'area', title: '健康' }] }) as any;
      return wrap({ situation: '', coreProblem: '', paths: [], decisions: [], priorities: [], firstWeek: [], risks: [], signals: [] }) as any;
    });
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '今年减重 8kg' })).body.map.id);
    expect(d.map.meta.generation.status).toBe('done');
    expect(d.map.meta.laborMindset).toMatchObject({ status: 'failed', error: '模型不可用' });
    expect(d.map.meta.generation.errors ?? []).toEqual([]);
  });
});
