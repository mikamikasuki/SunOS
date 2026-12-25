// Fixtures updated 2026-11-17: sharesAnchor now requires quotes from different maps to say the same concrete thing,
// so pairs of unrelated quotes used only to test other behaviour were given a shared phrase.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  commonFactorsMarkdown, dropDuplicates, findCommonFactors, mapText, settleFactors, similarity,
  type MapText,
} from '../../apps/server/src/thinking/common-factors.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// 跨地图的共同因素 (thinking/common-factors.ts, maps/common-factors.ts). Part A is pure. Part B calls findCommonFactors
// with a stub AI. Part C runs the maps endpoints and the common-factors-monthly template on an isolated throwaway
// database with the model stubbed. No real model calls.

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

const T1 = '我想两年内考过雅思拿到七分以上，目前每周工作五天，只有工作日晚上九点后才有空，周末要陪家人。';
const T2 = '副业接单需要先做作品集，我每天能投入的时间很少，工作日晚上九点后才有空闲，周末基本不接单。';
const T3 = '健身减脂计划每周练三次，训练时间固定放在晚上，午饭控制热量，周末再补一次有氧。';
const maps: MapText[] = [
  { id: 'm1', title: '学英语', text: T1 },
  { id: 'm2', title: '做副业', text: T2 },
  { id: 'm3', title: '健身减脂', text: T3 },
];

// ---------- Part A: pure ----------

describe('settleFactors (pure)', () => {
  const fac = (over: Record<string, unknown>) => ({ kind: '约束', factor: '晚上的时间很少', implication: '几个计划一起受影响', move: '这周把一个固定时段留出来', maps: [], ...over });

  it('a factor citing maps 1 and 2 with quotes in each map text is kept with the maps ids and titles', () => {
    const raw = { factors: [fac({ maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 2, quote: '工作日晚上九点后才有空闲' },
    ] })] };
    const out = settleFactors(raw, maps);
    expect(out.dropped).toBe(0);
    expect(out.mapCount).toBe(3);
    expect(out.factors).toHaveLength(1);
    expect(out.factors[0]!.kind).toBe('约束');
    expect(out.factors[0]!.maps).toEqual([
      { id: 'm1', title: '学英语', quote: '只有工作日晚上九点后才有空' },
      { id: 'm2', title: '做副业', quote: '工作日晚上九点后才有空闲' },
    ]);
  });

  it('a factor citing only one map is dropped and counted', () => {
    const out = settleFactors({ factors: [fac({ maps: [{ map: 1, quote: '只有工作日晚上九点后才有空' }] })] }, maps);
    expect(out.factors).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it('a quote invented for a map is removed; the factor is dropped when fewer than two citations remain', () => {
    const out = settleFactors({ factors: [fac({ maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 2, quote: '这句话根本不在任何地图里面' },
    ] })] }, maps);
    expect(out.factors).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it('a quote present only in the OTHER map is not accepted for the map that cites it', () => {
    // 「副业接单需要先做作品集」 is only in map 2; citing it as map 1 must not count.
    const out = settleFactors({ factors: [fac({ maps: [
      { map: 1, quote: '副业接单需要先做作品集' },
      { map: 2, quote: '副业接单需要先做作品集' },
    ] })] }, maps);
    expect(out.factors).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it('a wrong-map citation is removed but the factor is kept when two valid citations remain', () => {
    const out = settleFactors({ factors: [fac({ maps: [
      { map: 1, quote: '副业接单需要先做作品集' },
      { map: 2, quote: '工作日晚上九点后才有空闲' },
      { map: 3, quote: '训练时间固定放在晚上' },
    ] })] }, maps);
    expect(out.dropped).toBe(0);
    expect(out.factors[0]!.maps.map((m) => m.id)).toEqual(['m2', 'm3']);
  });

  it('unknown map numbers are ignored', () => {
    const outOne = settleFactors({ factors: [fac({ maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 9, quote: '只有工作日晚上九点后才有空' },
    ] })] }, maps);
    expect(outOne.factors).toEqual([]);
    expect(outOne.dropped).toBe(1);

    const outTwo = settleFactors({ factors: [fac({ maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 2, quote: '工作日晚上九点后才有空闲' },
      { map: 9, quote: '只有工作日晚上九点后才有空' },
      { map: 0, quote: '只有工作日晚上九点后才有空' },
    ] })] }, maps);
    expect(outTwo.factors[0]!.maps.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('the same map cited twice counts once', () => {
    const out = settleFactors({ factors: [fac({ maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 1, quote: '周末要陪家人' },
    ] })] }, maps);
    expect(out.factors).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it('an unknown kind is dropped', () => {
    const out = settleFactors({ factors: [fac({ kind: '情绪', maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 2, quote: '工作日晚上九点后才有空闲' },
    ] })] }, maps);
    expect(out.factors).toEqual([]);
    expect(out.dropped).toBe(1);
  });

  it('at most five factors are kept', () => {
    const factors = Array.from({ length: 7 }, (_, i) => fac({ factor: `共同因素 ${i}`, maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 2, quote: '工作日晚上九点后才有空闲' },
    ] }));
    const out = settleFactors({ factors }, maps);
    expect(out.factors).toHaveLength(5);
    expect(out.factors[4]!.factor).toBe('共同因素 4');
  });

  it('raw null or a string gives no factors', () => {
    for (const raw of [null, 'factors: []']) {
      expect(settleFactors(raw, maps)).toEqual({ factors: [], dropped: 0, mapCount: 3 });
    }
  });
});

describe('similarity (pure)', () => {
  it('identical texts score 1', () => {
    expect(similarity(T1, T1)).toBe(1);
  });

  it('a text contained in a longer one scores at least 0.95', () => {
    const long = `${T1}${T2}${T3}`;
    expect(similarity(T2, long)).toBeGreaterThanOrEqual(0.95);
    expect(similarity(long.slice(10, 90), long)).toBeGreaterThanOrEqual(0.95);
  });

  it('unrelated texts score low', () => {
    const cooking = '红烧肉要先把五花肉焯水，再用冰糖炒出糖色，小火慢炖一个多小时，最后收汁装盘。';
    const astronomy = '猎户座腰带上的三颗亮星排成一条直线，望远镜里能看到星云的淡淡光晕和尘埃云带。';
    expect(similarity(cooking, astronomy)).toBeLessThan(0.3);
  });

  it('an empty text scores 0', () => {
    expect(similarity('', T1)).toBe(0);
    expect(similarity(T1, '')).toBe(0);
  });
});

describe('dropDuplicates (pure)', () => {
  it('a short copy whose text is contained in an earlier long map is dropped and its title is listed', () => {
    // The copy repeats two of the three plans (about 90 characters): since 2026-11-17 the near-copy test applies only when
    // the shorter text has at least 60 character pairs, so a one-sentence map is not mistaken for a copy.
    const long: MapText = { id: 'L', title: '长地图', text: `${T1}${T2}${T3}` };
    const copy: MapText = { id: 'C', title: '测试副本', text: `${T2}${T3}` };
    const out = dropDuplicates([long, copy]);
    expect(out.kept.map((m) => m.id)).toEqual(['L']);
    expect(out.duplicates).toEqual(['测试副本']);
  });

  it('two different maps on the same topic with different wording are both kept', () => {
    const a: MapText = { id: 'a', title: '雅思计划甲', text: '我想两年内考过雅思拿到七分以上。目前每周工作五天，只有工作日晚上九点后才有空，周末要陪家人。计划每天背二十个单词，每周做两套真题，口语找语伴练习。最大的问题是听力总是掉分，阅读时间不够。' };
    const b: MapText = { id: 'b', title: '雅思计划乙', text: '目标是明年春天参加雅思考试，总分争取六点五。上班时间固定，能用来学习的主要是晚上九点以后的一小段时间，周末大多安排给家里。准备方式：背单词、刷听力、每周模考一次。难点在写作，需要找老师批改。' };
    const score = similarity(a.text, b.text);
    // Measured 2026-11-17 with the bigram overlap coefficient: 0.111, far below the 0.8 threshold.
    expect(score).toBeLessThan(0.8);
    expect(score).toBeCloseTo(0.111, 2);
    const out = dropDuplicates([a, b]);
    expect(out.kept.map((m) => m.id)).toEqual(['a', 'b']);
    expect(out.duplicates).toEqual([]);
  });
});

describe('mapText (pure)', () => {
  it('includes the request, life situation, core problem, priorities, risks, personal answers and options when present', () => {
    const text = mapText({
      title: '学英语', description: '两年内考过雅思', kind: 'life',
      meta: {
        prompt: '想考雅思',
        life: { situation: '工作日晚上有空', coreProblem: '时间不够', priorities: ['听力', '写作'], risks: [{ risk: '半途而废', signal: '一周没学' }] },
        atlas: { personal: { answers: { 预算: '两千元', 时间: '每天一小时' } }, options: [{ name: '报班', cost: '三千元' }] },
      },
    }, '这是概览');
    expect(text).toContain('需求：想考雅思');
    expect(text).toContain('一句话：两年内考过雅思');
    expect(text).toContain('现状：工作日晚上有空');
    expect(text).toContain('本质：时间不够');
    expect(text).toContain('先后顺序：听力；写作');
    expect(text).toContain('风险：半途而废（一周没学）');
    expect(text).toContain('情况：预算 两千元；时间 每天一小时');
    expect(text).toContain('方案：报班（三千元）');
    expect(text).toContain('概览：这是概览');
  });

  it('tolerates missing fields', () => {
    expect(mapText({ title: '空', kind: 'knowledge', meta: {} })).toBe('');
    expect(mapText({ title: '空', kind: 'life', meta: { life: {}, atlas: {} } }, '')).toBe('');
    expect(() => mapText({ title: '只有风险', kind: 'life', meta: { life: { risks: [{}] } } })).not.toThrow();
    expect(mapText({ title: '只有风险', kind: 'life', meta: { life: { risks: [{}] } } })).toContain('风险：（）');
  });
});

describe('commonFactorsMarkdown (pure)', () => {
  it('says so when fewer than two maps are active', () => {
    expect(commonFactorsMarkdown({ factors: [], dropped: 0, mapCount: 1, at: 'x' })).toContain('不到两张');
  });

  it('when none are found it says so and mentions the dropped count when above zero', () => {
    const none = commonFactorsMarkdown({ factors: [], dropped: 2, mapCount: 3, at: 'x' });
    expect(none).toContain('没有找到');
    expect(none).toContain('另有 2 个候选');
    expect(commonFactorsMarkdown({ factors: [], dropped: 0, mapCount: 3, at: 'x' })).not.toContain('已去掉');
  });

  it('when found it lists each map with its quote', () => {
    const md = commonFactorsMarkdown({ mapCount: 3, dropped: 0, at: 'x', factors: [{
      kind: '约束', factor: '晚上的时间很少', implication: '几个计划一起受影响', move: '留出固定时段',
      maps: [{ id: 'm1', title: '学英语', quote: '只有工作日晚上九点后才有空' }, { id: 'm2', title: '做副业', quote: '工作日晚上九点后才有空闲' }],
    }] });
    expect(md).toContain('**约束：晚上的时间很少**');
    expect(md).toContain('- 「学英语」：「只有工作日晚上九点后才有空」');
    expect(md).toContain('- 「做副业」：「工作日晚上九点后才有空闲」');
    expect(md).toContain('影响：几个计划一起受影响');
    expect(md).toContain('这个月：留出固定时段');
  });
});

// ---------- Part B: findCommonFactors with a stub AI ----------

describe('findCommonFactors with a stub AI', () => {
  it('with fewer than two maps it makes no model call', async () => {
    const generate = vi.fn(async () => wrap({ factors: [] }));
    const out = await findCommonFactors({ generate } as any, { maps: [maps[0]!], feature: 'test' });
    expect(out.factors).toEqual([]);
    expect(out.mapCount).toBe(1);
    expect(generate).not.toHaveBeenCalled();
  });

  it('two maps that are copies of each other count as one map and make no model call', async () => {
    const generate = vi.fn(async () => wrap({ factors: [] }));
    const out = await findCommonFactors({ generate } as any, { maps: [{ ...maps[0]!, text: `${T1}${T3}` }, { id: 'x', title: '副本', text: `${T1}${T3}` }], feature: 'test' });
    expect(out.mapCount).toBe(1);
    expect(out.duplicates).toEqual(['副本']);
    expect(generate).not.toHaveBeenCalled();
  });

  it('the prompt lists M1 and M2 with their titles, and the call uses lens none', async () => {
    const generate = vi.fn(async () => wrap({ factors: [] }));
    await findCommonFactors({ generate } as any, { maps: maps.slice(0, 2), feature: 'test' });
    expect(generate).toHaveBeenCalledTimes(1);
    const req = (generate.mock.calls[0] as any[])[0];
    expect(req.lens).toBe('none');
    expect(req.prompt).toContain('M1「学英语」');
    expect(req.prompt).toContain('M2「做副业」');
    expect(req.prompt).toContain(T1);
  });

  it('the quote check uses the text cut to 2500 characters: a quote from beyond that is rejected, one before it is accepted', async () => {
    const filler = Array.from({ length: 400 }, (_, i) => `第${i}件事安排在第${i % 52}周进行。`).join('');
    expect(filler.length).toBeGreaterThan(2600);
    const tailPhrase = '结尾写着工作日晚上九点后才有空';
    const headPhrase = '开头写着工作日晚上九点后才有空';
    const a: MapText = { id: 'a', title: '甲计划', text: T1 };
    const late: MapText = { id: 'b', title: '乙计划', text: `${filler.slice(0, 2550)}${tailPhrase}` };
    const early: MapText = { id: 'c', title: '丙计划', text: `${headPhrase}。${filler}` };
    const reply = (quoteOfB: string) => wrap({ factors: [{ kind: '约束', factor: '时间', implication: '影响', move: '做一步', maps: [
      { map: 1, quote: '只有工作日晚上九点后才有空' },
      { map: 2, quote: quoteOfB },
    ] }] });

    const rejecting = { generate: vi.fn(async () => reply(tailPhrase)) };
    const outLate = await findCommonFactors(rejecting as any, { maps: [a, late], feature: 'test' });
    expect(outLate.factors).toEqual([]);
    expect(outLate.dropped).toBe(1);

    const accepting = { generate: vi.fn(async () => reply(headPhrase)) };
    const outEarly = await findCommonFactors(accepting as any, { maps: [a, early], feature: 'test' });
    expect(outEarly.factors).toHaveLength(1);
    expect(outEarly.factors[0]!.maps.map((m) => m.id)).toEqual(['a', 'c']);
  });
});

// ---------- Part C: endpoints and the template on an isolated database ----------

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_common_factors' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

/** The model stub: answers the factors schema with the given reply; every other call gets an empty object. */
function stubFactors(reply: unknown) {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (opts: any) => {
    const isFactors = 'factors' in (opts.schema?.properties ?? {});
    return (isFactors ? wrap(structuredClone(reply)) : wrap({})) as any;
  }) as any;
}

describe('maps-common endpoints', () => {
  it('GET before any run returns { result: null }', async () => {
    const res = await t.call('GET', '/api/maps-common');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ result: null });
  });

  it('POST with fewer than two eligible maps returns 400 TOO_FEW_MAPS, and invest, mind and archived maps do not count', async () => {
    await t.db.query("INSERT INTO maps(kind,title,description,meta) VALUES ('invest','投资组合测试标题','只给投资用','{}')");
    await t.db.query("INSERT INTO maps(kind,title,description,meta) VALUES ('mind','思考测试标题','','{}')");
    await t.db.query("INSERT INTO maps(kind,title,description,meta,archived) VALUES ('life','已归档测试标题','',$1,true)", [JSON.stringify({ life: { situation: '已经归档的情况' } })]);
    const spy = stubFactors({ factors: [] });
    const res = await t.call('POST', '/api/maps-common', {});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('TOO_FEW_MAPS');
    expect(spy).not.toHaveBeenCalled();
  });

  it('with two eligible maps a found factor is stored and returned by GET; only life and knowledge maps are sent', async () => {
    // The life map is updated a day earlier, so the knowledge map is M1.
    const life = (await t.db.query(
      "INSERT INTO maps(kind,title,description,meta,updated_at) VALUES ('life','学英语考雅思','', $1, now() - interval '1 day') RETURNING id",
      [JSON.stringify({ life: { situation: '工作日晚上九点后才有空', coreProblem: '时间太少' } })],
    )).rows[0].id as string;
    const knowledge = (await t.db.query(
      "INSERT INTO maps(kind,title,description,meta) VALUES ('knowledge','记账习惯','', $1) RETURNING id",
      [JSON.stringify({ prompt: '想把记账坚持下来，只能在工作日晚上九点后花十分钟', atlas: { options: [{ name: '手机应用', cost: '免费' }] } })],
    )).rows[0].id as string;

    const spy = stubFactors({ factors: [{ kind: '约束', factor: '晚上的可用时间很少', implication: '几件事一起受影响', move: '这周固定一个晚上的时段', maps: [
      { map: 1, quote: '只能在工作日晚上九点后花十分钟' },
      { map: 2, quote: '工作日晚上九点后才有空' },
    ] }] });
    const res = await t.call('POST', '/api/maps-common', {});
    expect(res.status).toBe(200);
    expect(res.body.mapCount).toBe(2);
    expect(res.body.factors).toHaveLength(1);
    expect(res.body.factors[0].maps.map((m: any) => m.id)).toEqual([knowledge, life]);

    const req = (spy.mock.calls[0] as any[])[0];
    expect(req.prompt).toContain('M1「记账习惯」');
    expect(req.prompt).toContain('M2「学英语考雅思」');
    expect(req.prompt).not.toContain('投资组合测试标题');
    expect(req.prompt).not.toContain('思考测试标题');
    expect(req.prompt).not.toContain('已归档测试标题');

    const stored = await t.call('GET', '/api/maps-common');
    expect(stored.status).toBe(200);
    expect(stored.body.result.factors).toHaveLength(1);
    expect(stored.body.result.factors[0].factor).toBe('晚上的可用时间很少');
    expect(stored.body.result.mapCount).toBe(2);
  });
});

describe('common-factors-monthly template', () => {
  async function runTemplate() {
    const wf = await t.call('POST', '/api/workflows', { templateId: 'common-factors-monthly' });
    expect(wf.status).toBe(200);
    const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, {});
    expect(started.status).toBe(200);
    const run = await waitForRun(t, started.body.runId, 30000);
    return { workflowId: wf.body.id as string, run };
  }

  async function inboxFor(workflowId: string) {
    const res = await t.call('GET', '/api/inbox');
    expect(res.status).toBe(200);
    return (res.body.items as any[]).filter((i) => i.workflowId === workflowId);
  }

  it('sends an inbox item when factors were found', async () => {
    stubFactors({ factors: [{ kind: '约束', factor: '晚上的可用时间很少', implication: '几件事一起受影响', move: '这周固定一个晚上的时段', maps: [
      { map: 1, quote: '只能在工作日晚上九点后花十分钟' },
      { map: 2, quote: '工作日晚上九点后才有空' },
    ] }] });
    const { workflowId, run } = await runTemplate();
    expect(run.status).toBe('succeeded');
    const items = await inboxFor(workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('地图之间的共同点');
    expect(items[0].body).toContain('晚上的可用时间很少');
  });

  it('makes no inbox item when the stub returns no factors', async () => {
    stubFactors({ factors: [] });
    const { workflowId, run } = await runTemplate();
    expect(run.status).toBe('succeeded');
    expect(await inboxFor(workflowId)).toEqual([]);
  });
});

describe('sharesAnchor: factors must say the same concrete thing (evaluation false positives, 2026-11-17)', () => {
  it('rejects generic overlaps that are true of almost any two plans', async () => {
    const { sharesAnchor } = await import('../../apps/server/src/thinking/common-factors.js');
    expect(sharesAnchor('每天固定练习半小时', '每周练车两次')).toBe(false);
    expect(sharesAnchor('需要一位老师带着练', '需要教练指导')).toBe(false);
    expect(sharesAnchor('要坚持下去才有效果', '贵在长期坚持')).toBe(false);
  });

  it('accepts the same evening, the same money, the same number', async () => {
    const { sharesAnchor } = await import('../../apps/server/src/thinking/common-factors.js');
    expect(sharesAnchor('只有工作日晚上九点后才有空', '下班回家已经晚上九点')).toBe(true);
    expect(sharesAnchor('首付打算用全部 30 万存款', '开店启动资金 30 万')).toBe(true);
    expect(sharesAnchor('用积蓄付首付', '开店要动用积蓄')).toBe(true);
  });

  it('does not count a grammar-only run such as 「的时候」 as an anchor', async () => {
    const { sharesAnchor } = await import('../../apps/server/src/thinking/common-factors.js');
    expect(sharesAnchor('累的时候不想动', '忙的时候顾不上')).toBe(false);
  });
});

describe('review findings, 2026-11-17', () => {
  it('a one-sentence map is not dropped as a copy of a long plan that shares everyday words', () => {
    const short: MapText = { id: 's', title: '找工作', text: '需求：我想找一份更好的工作，多点时间陪家人' };
    const long: MapText = { id: 'l', title: '云南旅行', text: '需求：我想带父母去云南玩十天，多点时间陪家人。'.repeat(6) };
    expect(dropDuplicates([short, long]).duplicates).toEqual([]);
  });

  it('a bare shared digit is not an anchor; the same number with the same unit is', async () => {
    const { sharesAnchor } = await import('../../apps/server/src/thinking/common-factors.js');
    expect(sharesAnchor('每周跑5次', '存款5万')).toBe(false);
    expect(sharesAnchor('第1周开始', '每月1号还房贷')).toBe(false);
    expect(sharesAnchor('首付打算用 30 万', '开店要 30万')).toBe(true);
  });
});
