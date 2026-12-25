import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeFirstPrinciples, firstPrinciplesMarkdown, MAX_CANDIDATES, MAX_LENSES, settleEssence, settleScout, type FirstPrinciples } from '../../apps/server/src/thinking/first-principles.js';
import { disciplines, findTheory, theories, theoryCatalogText } from '../../apps/server/src/thinking/theories.js';
import { AiError } from '../../apps/server/src/ai/types.js';

// Tests for the 多学科透视 (lenses), 本质拆解 (essence) and 回到需求 (backToNeed) parts of the first-principles agent, and
// for the theory catalogue. The model is a fake AiService whose generate() answers by the request's schema; no database
// and no real model calls. Helpers are copied from first-principles.test.ts (kindOf, wrap, stub per call kind).

// Spec change 2026-11-18: 理论检索 stage ('scout'), right after decompose; its schema has a candidates property.
type Kind = 'decompose' | 'scout' | 'lenses' | 'essence' | 'rebuild' | 'weigh' | 'review' | 'laws' | 'chat';
/** Which agent call a generate request is, by its schema. The essence schema has layers and chain, the lens schema lenses and crossLinks. */
const kindOf = (schema: any): Kind => {
  const p = schema?.properties ?? {};
  if ('candidates' in p) return 'scout';
  if ('fundamentals' in p) return 'decompose';
  if ('layers' in p && 'chain' in p) return 'essence';
  if ('lenses' in p && 'crossLinks' in p) return 'lenses';
  // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call (ledger, effects, backToNeed), so it is checked before 'rebuild'.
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
    { id: 'F3', truth: '他每月放弃九千元的工资收入', kind: '人与行为', whyBedrock: '用户提供的处境', evidence: '用户提供', confidence: '确定' },
  ],
  quantities: [{ name: '月租金', value: '15000 元', source: '用户提供', status: '有出处' }],
  assumptions: [{ belief: '开店就能赚钱', origin: '类比', verdict: '取决于条件', reason: 'F1、F3', condition: '客流能覆盖固定成本' }],
};

const lens = (id: string, over: Record<string, unknown> = {}) => ({
  id, discipline: '经济学', theory: '机会成本', mechanism: '放弃的最好替代选项的价值', premise: '有可比较的替代选项',
  application: '他每月放弃的工资约九千元，这是开店的隐性成本，不在店铺的账上', uses: ['F3'], implication: '算清放弃的收入', direction: '不利', ...over,
});
const LENSES = {
  lenses: [
    lens('L1'),
    lens('L2', { discipline: '心理与行为科学', theory: '损失厌恶', application: '存款六万元，失败的损失会比同样大小的收益更让人痛苦', uses: ['F3'], implication: '设定止损线', direction: '不利' }),
    lens('L3', { discipline: '数学与概率', theory: '复利', application: '房租每月固定，早期亏损会按月累积', uses: ['F2', '月租金'], implication: '看累计亏损', direction: '不利' }),
  ],
  crossLinks: [{ kind: '冲突', lenses: ['L1', 'L2'], explanation: '机会成本与损失厌恶都指向不开', resolution: '收入稳定时不开更稳' }],
};
const ESSENCE = {
  surface: '要不要开一家奶茶店',
  layers: [
    { why: '为什么会亏', answer: '房租是固定成本，销量低时每月都要付', uses: ['F2', '月租金'] },
    { why: '背后是什么', answer: '客流能否覆盖固定成本，取决于日均客流', uses: ['F1', 'L1'] },
  ],
  chain: [
    { from: 'F1', to: 'L1', how: '收入等于客流乘以客单价，所以放弃的收入要和客流一起算' },
    { from: 'L1', to: 'L2', how: '放弃的收入越高，失败的损失就越让人痛苦' },
  ],
  core: '客流能否覆盖固定成本',
  coreWhy: '客流变了，收入和亏损都跟着变；客流不变，换店址或菜单都救不了固定成本',
  uses: ['F1', 'F2'],
};
const REBUILD = {
  rebuild: [
    { step: '固定成本每月约 1.5 万元', uses: ['F2', '月租金'], reasoning: '租金固定，不随销量下降' },
    { step: '需要稳定的日均客流才能覆盖成本', uses: ['F1'], reasoning: '收入等于客流乘以客单价' },
  ],
  conclusion: '在没有确定客流之前不应直接开店',
  nonConsensus: [{ option: '先用快闪摊位试卖', why: 'F3 说明放弃的收入是真实成本', risk: '摊位收入不稳定' }],
  leverage: [{ lever: '客单价', effect: '客单价提高 10% 约抬高收入 10%' }],
  firstStep: '用两周在目标点位做客流计数，看日均人数是否超过盈亏线',
  premortem: [],
};
// Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call; its fixtures live here, not in REBUILD.
const WEIGH = {
  ledger: [],
  effects: [],
  backToNeed: {
    need: '他想知道要不要辞职开店', answer: '先不辞职，用两周验证客流', why: '固定成本由客流决定，客流未知前辞职等于赌客流',
    plan: [{ when: '本周', action: '在目标点位计数客流', check: '日均超过盈亏线则继续' }], notFor: '如果已有稳定客户来源',
  },
};
const REVIEW = {
  issues: [{ target: 'F1', problem: '客单价的水平没有出处', fix: '补充同类店铺的客单价数据' }],
  downgrade: ['F2'],
  misapplied: [],
  essence: { holds: true, why: '客流决定收入和亏损' },
  unknowns: [{ question: '目标点位的日均客流', howToFind: '现场计数两周', wouldChange: '低于盈亏线则不开' }],
  confidence: '中',
  confidenceWhy: '客流数据尚未核实',
  verdict: '在没有确定客流之前不应直接开店',
};

type Override = Partial<Record<Kind, (opts: any) => any>>;
const defaults: Record<Kind, (opts: any) => any> = {
  decompose: () => wrap(structuredClone(DECOMPOSE)),
  scout: () => wrap({ candidates: [] }),
  lenses: () => wrap(structuredClone(LENSES)),
  essence: () => wrap(structuredClone(ESSENCE)),
  rebuild: () => wrap(structuredClone(REBUILD)),
  // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call.
  weigh: () => wrap(structuredClone(WEIGH)),
  review: () => wrap(structuredClone(REVIEW)),
  laws: () => wrap({ checks: [] }),
  chat: () => wrap({ reply: '好的', proposals: [], lookups: [] }),
};
/** A fake AiService: generate() answers per call kind, with optional overrides (they may throw or return a promise). */
function fakeAi(override: Override = {}) {
  const generate = vi.fn(async (opts: any) => {
    const kind = kindOf(opts.schema);
    const custom = override[kind];
    return custom ? custom(opts) : defaults[kind](opts);
  });
  return { ai: { generate } as any, generate };
}
const kindsOf = (generate: { mock: { calls: any[][] } }) => generate.mock.calls.map((c) => kindOf(c[0].schema));
const run = (ai: any, extra: Record<string, unknown> = {}) => analyzeFirstPrinciples(ai, { topic: '要不要开一家奶茶店', context: '月薪 9000，存款 6 万', feature: 'test.lenses', ...extra });
const lensesOverride = (lenses: unknown[], crossLinks: unknown[] = []): Override => ({ lenses: () => wrap({ lenses, crossLinks }) });
const rebuildOverride = (over: Record<string, unknown>): Override => ({ rebuild: () => wrap({ ...structuredClone(REBUILD), ...over }) });
// Spec change 2026-11-18: ledger, effects and backToNeed come from the weigh call.
const weighOverride = (over: Record<string, unknown>): Override => ({ weigh: () => wrap({ ...structuredClone(WEIGH), ...over }) });

afterEach(() => { vi.restoreAllMocks(); });

describe('theories.ts catalogue', () => {
  it('findTheory finds by exact name and by alias', () => {
    expect(findTheory('损失厌恶')?.name).toBe('损失厌恶');
    expect(findTheory('前景理论')?.name).toBe('损失厌恶');
    expect(findTheory('木桶效应')?.name).toBe('瓶颈与约束理论');
    expect(findTheory('S曲线')?.name).toBe('技术扩散曲线');
    expect(findTheory('矛盾论')?.name).toBe('主要矛盾');
    expect(findTheory('37%法则')?.name).toBe('最优停止');
    expect(findTheory('黑天鹅')?.name).toBe('肥尾与极端事件');
  });

  it('unknown names give null, and an ambiguous fragment that matches several entries gives null', () => {
    expect(findTheory('完全不存在的理论')).toBeNull();
    expect(findTheory('')).toBeNull();
    // 「理论」 is contained in several entries (瓶颈与约束理论, 人力资本理论 ...), so it must not pick one.
    expect(findTheory('理论')).toBeNull();
  });

  it('every theory has a discipline from the list, and every discipline has at least one theory', () => {
    for (const t of theories) expect(disciplines).toContain(t.discipline);
    for (const d of disciplines) expect(theories.some((t) => t.discipline === d), d).toBe(true);
  });

  it('no duplicate names or aliases across entries', () => {
    const seen = new Map<string, string>();
    const dupes: string[] = [];
    for (const t of theories) {
      for (const n of [t.name, ...(t.aliases ?? [])]) {
        const key = n.replace(/[\s（）()·、，,。.「」“”"'-]/g, '').toLowerCase();
        if (seen.has(key)) dupes.push(`「${n}」 in 「${seen.get(key)}」 and 「${t.name}」`);
        else seen.set(key, t.name);
      }
    }
    expect(dupes).toEqual([]);
  });

  it('theoryCatalogText mentions every discipline', () => {
    const text = theoryCatalogText();
    for (const d of disciplines) expect(text).toContain(d);
  });
});

describe('多学科透视 (lenses)', () => {
  it('a lens citing an existing fact and a catalogue theory is kept, with the catalogue discipline and the canonical name', async () => {
    const { ai } = fakeAi(lensesOverride([lens('L1', { theory: '前景理论', discipline: '经济学', uses: ['F3'] })]));
    const fp = await run(ai);
    expect(fp.lenses).toHaveLength(1);
    const l = fp.lenses![0]!;
    expect(l.id).toBe('L1');
    expect(l.inCatalog).toBe(true);
    expect(l.theory).toBe('损失厌恶');
    expect(l.discipline).toBe('心理与行为科学');
  });

  it('a lens naming a theory outside the catalogue is kept with inCatalog false', async () => {
    const { ai } = fakeAi(lensesOverride([lens('L1', { theory: '完全虚构的理论', discipline: '经济学' })]));
    const fp = await run(ai);
    expect(fp.lenses).toHaveLength(1);
    expect(fp.lenses![0]!.inCatalog).toBe(false);
    expect(fp.lenses![0]!.theory).toBe('完全虚构的理论');
  });

  it('a lens citing only F99, or nothing, is dropped', async () => {
    const { ai } = fakeAi(lensesOverride([lens('L1', { uses: ['F99'] }), lens('L2', { uses: [] }), lens('L3')]));
    const fp = await run(ai);
    expect(fp.lenses!.map((l) => l.id)).toEqual(['L3']);
  });

  it('a lens without application text is dropped', async () => {
    const { ai } = fakeAi(lensesOverride([lens('L1', { application: '' }), lens('L2')]));
    const fp = await run(ai);
    expect(fp.lenses!.map((l) => l.id)).toEqual(['L2']);
  });

  it('a lens with an unknown discipline and an unknown theory is dropped; a known theory with an unknown discipline is kept', async () => {
    const { ai } = fakeAi(lensesOverride([
      lens('L1', { discipline: '魔法学', theory: '虚构理论' }),
      lens('L2', { discipline: '魔法学', theory: '复利' }),
    ]));
    const fp = await run(ai);
    expect(fp.lenses!.map((l) => [l.id, l.discipline])).toEqual([['L2', '数学与概率']]);
  });

  it('model-given lens ids are kept after an earlier lens is dropped, and a crossLink keeps only ids that survive', async () => {
    const { ai } = fakeAi(lensesOverride(
      [lens('L1', { application: '' }), lens('L2'), lens('L3', { theory: '复利', discipline: '数学与概率' })],
      [
        { kind: '叠加', lenses: ['L2', 'L3'], explanation: '两者都指向看累计', resolution: '放大' },
        { kind: '冲突', lenses: ['L1', 'L2'], explanation: '只剩一个有效编号', resolution: '无' },
      ],
    ));
    const fp = await run(ai);
    expect(fp.lenses!.map((l) => l.id)).toEqual(['L2', 'L3']);
    expect(fp.crossLinks).toHaveLength(1);
    expect(fp.crossLinks![0]!.lenses).toEqual(['L2', 'L3']);
  });

  it('at most MAX_LENSES (16) lenses are kept', async () => {
    expect(MAX_LENSES).toBe(16);
    const many = Array.from({ length: 20 }, (_, i) => lens(`L${i + 1}`));
    const { ai } = fakeAi(lensesOverride(many));
    const fp = await run(ai);
    expect(fp.lenses).toHaveLength(16);
    expect(fp.lenses!.map((l) => l.id)).toEqual(Array.from({ length: 16 }, (_, i) => `L${i + 1}`));
  });

  it('the lens stage system prompt contains the catalogue, and the rebuild prompt contains the kept lenses', async () => {
    const { ai, generate } = fakeAi();
    await run(ai);
    const lensCall = generate.mock.calls.map((c) => c[0] as any).find((c) => kindOf(c.schema) === 'lenses')!;
    expect(lensCall.system).toContain('损失厌恶');
    expect(lensCall.system).toContain('机会成本');
    const rebuildCall = generate.mock.calls.map((c) => c[0] as any).find((c) => kindOf(c.schema) === 'rebuild')!;
    expect(rebuildCall.prompt).toContain('他每月放弃的工资约九千元');
  });
});

describe('rebuild, ledger, effects and the critic', () => {
  it('rebuild steps keep L ids that exist, drop the others', async () => {
    const { ai } = fakeAi(rebuildOverride({ rebuild: [{ step: '步骤', uses: ['L2', 'F1', 'L9'], reasoning: 'r' }] }));
    const fp = await run(ai);
    expect(fp.rebuild[0]!.uses).toEqual(['L2', 'F1']);
  });

  it('a ledger point citing nothing valid is dropped, and an option left with no pros and no cons is dropped', async () => {
    const { ai } = fakeAi(weighOverride({ ledger: [
      { option: '开店', pros: [{ point: '有收入', cites: ['L2'] }, { point: '无依据', cites: ['F99'] }], cons: [{ point: '无依据', cites: ['F99'] }], netView: '值得试' },
      { option: '不开', pros: [{ point: '无依据', cites: ['nothing'] }], cons: [], netView: '' },
      { option: '空方案', pros: [], cons: [], netView: '' },
    ] }));
    const fp = await run(ai);
    expect(fp.ledger!.map((o) => o.option)).toEqual(['开店']);
    expect(fp.ledger![0]!.pros).toEqual([{ point: '有收入', cites: ['L2'] }]);
    expect(fp.ledger![0]!.cons).toEqual([]);
  });

  it('effects without valid citations are dropped; order 3 is kept and any other order becomes 2', async () => {
    const { ai } = fakeAi(weighOverride({ effects: [
      { order: 3, effect: '三阶效应', via: ['L1'], horizon: '两年' },
      { order: 4, effect: '二阶效应', via: ['F1'], horizon: '' },
      { order: 2, effect: '无依据', via: ['F99'], horizon: '' },
    ] }));
    const fp = await run(ai);
    expect(fp.effects!.map((e) => [e.order, e.effect])).toEqual([[3, '三阶效应'], [2, '二阶效应']]);
  });

  it('critic misapplied with an existing L id flags that lens; an unknown id is ignored', async () => {
    const { ai } = fakeAi({ review: () => wrap({ ...structuredClone(REVIEW), misapplied: [{ lens: 'L2', why: '前提不满足' }, { lens: 'L9', why: '不存在' }] }) });
    const fp = await run(ai);
    expect(fp.lenses!.find((l) => l.id === 'L2')!.flagged).toMatch(/^审查认为这条理论用得不准：前提不满足/);
    expect(fp.lenses!.find((l) => l.id === 'L1')!.flagged).toBeUndefined();
    expect(fp.lenses!.some((l) => l.flagged?.includes('不存在'))).toBe(false);
  });

  it('when the lens stage throws (not aborted) the analysis completes with no lenses and the rebuild prompt says （无）', async () => {
    const { ai, generate } = fakeAi({ lenses: () => { throw new Error('模型超时'); } });
    const fp = await run(ai);
    expect(fp.lenses).toEqual([]);
    expect(fp.crossLinks).toEqual([]);
    expect(fp.essence).toBeUndefined();
    expect(fp.rebuild.length).toBeGreaterThan(0);
    // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call.
    expect(kindsOf(generate)).toEqual(['decompose', 'scout', 'lenses', 'rebuild', 'weigh', 'review', 'laws']);
    const rebuildCall = generate.mock.calls.map((c) => c[0] as any).find((c) => kindOf(c.schema) === 'rebuild')!;
    expect(rebuildCall.prompt).toContain('多学科透镜：\n（无）');
  });

  it('when the lens stage throws after an abort, the error is rethrown', async () => {
    const ctrl = new AbortController();
    const { ai } = fakeAi({ lenses: () => { ctrl.abort(); throw new Error('已中止'); } });
    await expect(run(ai, { signal: ctrl.signal })).rejects.toThrow('已中止');
  });
});

describe('本质拆解 (essence)', () => {
  it('runs after the lenses and before the rebuild when at least one lens was kept', async () => {
    const { ai, generate } = fakeAi();
    const fp = await run(ai);
    // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call.
    expect(kindsOf(generate)).toEqual(['decompose', 'scout', 'lenses', 'essence', 'rebuild', 'weigh', 'review', 'laws']);
    expect(fp.essence?.core).toBe(ESSENCE.core);
  });

  it('is skipped when no lens was kept', async () => {
    const { ai, generate } = fakeAi(lensesOverride([]));
    const fp = await run(ai);
    // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call.
    expect(kindsOf(generate)).toEqual(['decompose', 'scout', 'lenses', 'rebuild', 'weigh', 'review', 'laws']);
    expect(fp.essence).toBeUndefined();
  });

  it('when the essence stage throws (not aborted) the analysis completes without essence', async () => {
    const { ai, generate } = fakeAi({ essence: () => { throw new Error('超时'); } });
    const fp = await run(ai);
    expect(fp.essence).toBeUndefined();
    expect(kindsOf(generate)).toContain('rebuild');
  });

  it('when the essence stage throws after an abort, the error is rethrown', async () => {
    const ctrl = new AbortController();
    const { ai } = fakeAi({ essence: () => { ctrl.abort(); throw new Error('已中止'); } });
    await expect(run(ai, { signal: ctrl.signal })).rejects.toThrow('已中止');
  });

  it('the rebuild and critic prompts contain the essence text', async () => {
    const { ai, generate } = fakeAi();
    await run(ai);
    const calls = generate.mock.calls.map((c) => c[0] as any);
    const rebuildCall = calls.find((c) => kindOf(c.schema) === 'rebuild')!;
    const reviewCall = calls.find((c) => kindOf(c.schema) === 'review')!;
    for (const prompt of [rebuildCall.prompt, reviewCall.prompt]) {
      expect(prompt).toContain('本质拆解');
      expect(prompt).toContain(ESSENCE.core);
    }
  });

  it('critic essence holds false flags the essence; holds true leaves it unflagged', async () => {
    const flagged = fakeAi({ review: () => wrap({ ...structuredClone(REVIEW), essence: { holds: false, why: '只是表象' } }) });
    const fp1 = await run(flagged.ai);
    expect(fp1.essence!.flagged).toMatch(/^审查认为这还不是本质：只是表象/);

    const ok = fakeAi();
    const fp2 = await run(ok.ai);
    expect(fp2.essence!.flagged).toBeUndefined();
  });

  it('settleEssence keeps layer order, drops a layer without an answer, and normalises citations', () => {
    const known = new Set(['F1', 'F2', 'L1', 'L2', '月租金']);
    const e = settleEssence({
      surface: 's', core: '本质', coreWhy: 'w', uses: ['l1', 'f2', 'F9'],
      layers: [
        { why: 'a', answer: 'x', uses: ['F1'] },
        { why: 'b', answer: '', uses: ['L2'] },
        { why: 'c', answer: 'y', uses: ['l2', 'f2', 'F9'] },
        { why: 'd', answer: 'z', uses: [] },
      ],
      chain: [{ from: 'F1', to: 'L1', how: 'h' }, { from: 'L1', to: 'L2', how: 'h' }],
    }, known)!;
    expect(e.layers.map((l) => l.why)).toEqual(['a', 'c', 'd']);
    expect(e.layers[1]!.uses).toEqual(['L2', 'F2']);
    expect(e.uses).toEqual(['L1', 'F2']);
  });

  // Spec change 2026-11-18: chain links may come in any order; 「赢」 allowed as end
  const chainOf = (chain: unknown[], known = new Set(['F1', 'F2', 'F3', 'L1', 'L2', 'L3'])) =>
    settleEssence({ core: '本质', layers: [{ why: 'a', answer: 'x', uses: [] }, { why: 'b', answer: 'y', uses: [] }], chain }, known)!.chain.map((c) => `${c.from}->${c.to}`);

  it('settleEssence chain: needs known ids, a how, different from and to; lens links need a path from a fact; max 10', () => {
    const e = chainOf([
      { from: 'F1', to: 'L1', how: 'h' },
      { from: 'L1', to: 'L1', how: 'h' },   // same id
      { from: 'F9', to: 'L2', how: 'h' },   // unknown id
      { from: 'F2', to: 'L2', how: '' },    // no how
      { from: 'L3', to: 'F3', how: 'h' },   // L3 is reached by F2->L3 (a fact root): kept, in any order
      { from: 'L1', to: 'L2', how: 'h' },   // L1 reached from F1: kept
      { from: 'F2', to: 'L3', how: 'h' },   // starts from a fact: a root, kept
    ]);
    expect(e).toEqual(['F1->L1', 'L3->F3', 'L1->L2', 'F2->L3']);

    const ids = Array.from({ length: 12 }, (_, i) => `L${i + 1}`);
    const long = settleEssence({ core: '本质', layers: [{ why: 'a', answer: 'x', uses: [] }, { why: 'b', answer: 'y', uses: [] }],
      chain: [{ from: 'F1', to: 'L1', how: 'h' }, ...ids.slice(0, -1).map((id, i) => ({ from: id, to: ids[i + 1], how: 'h' }))] }, new Set(['F1', ...ids]))!;
    expect(long.chain).toHaveLength(10);
  });

  it('a chain link that comes before its strand is kept (out-of-order strand)', () => {
    expect(chainOf([{ from: 'L1', to: 'L2', how: 'h' }, { from: 'F1', to: 'L1', how: 'h' }])).toEqual(['L1->L2', 'F1->L1']);
  });

  it('a lens link with no path from a fact is dropped', () => {
    expect(chainOf([{ from: 'L2', to: 'L3', how: 'h' }])).toEqual([]);
  });

  it('「赢」 as the to of a link is kept; as the from it is dropped', () => {
    expect(chainOf([{ from: 'F1', to: '赢', how: 'h' }])).toEqual(['F1->赢']);
    expect(chainOf([{ from: '赢', to: 'L1', how: 'h' }, { from: 'F1', to: 'L1', how: 'h' }])).toEqual(['F1->L1']);
    expect(chainOf([{ from: 'L1', to: '赢', how: 'h' }, { from: 'F1', to: 'L1', how: 'h' }])).toEqual(['L1->赢', 'F1->L1']);
  });

  it('a cycle of lens links with no fact root is dropped', () => {
    expect(chainOf([{ from: 'L1', to: 'L2', how: 'h' }, { from: 'L2', to: 'L1', how: 'h' }])).toEqual([]);
  });

  it('settleEssence is undefined when the core is empty or there are fewer than two layers', () => {
    const known = new Set(['F1']);
    const two = [{ why: 'a', answer: 'x', uses: [] }, { why: 'b', answer: 'y', uses: [] }];
    expect(settleEssence({ core: '', layers: two, chain: [] }, known)).toBeUndefined();
    expect(settleEssence({ core: '本质', layers: [two[0]], chain: [] }, known)).toBeUndefined();
    expect(settleEssence(undefined, known)).toBeUndefined();
  });
});

describe('回到你的需求 (backToNeed)', () => {
  it('is kept when it has an answer, and its plan drops items without an action and keeps at most six', async () => {
    const plan = [
      { when: '本周', action: '计数客流', check: '看日均' },
      { when: '一个月', action: '', check: '无行动' },
      ...Array.from({ length: 6 }, (_, i) => ({ when: `第${i + 2}周`, action: `动作${i}`, check: 'c' })),
    ];
    const { ai } = fakeAi(weighOverride({ backToNeed: { need: 'n', answer: '先不辞职', why: 'w', plan, notFor: '' } }));
    const fp = await run(ai);
    expect(fp.backToNeed!.answer).toBe('先不辞职');
    expect(fp.backToNeed!.plan).toHaveLength(6);
    expect(fp.backToNeed!.plan.every((p) => p.action)).toBe(true);
  });

  it('is absent when the answer is empty', async () => {
    const { ai } = fakeAi(weighOverride({ backToNeed: { need: 'n', answer: '', why: 'w', plan: [], notFor: '' } }));
    const fp = await run(ai);
    expect(fp.backToNeed).toBeUndefined();
  });
});

describe('firstPrinciplesMarkdown', () => {
  it('includes the new sections when present, and never prints undefined', async () => {
    const { ai } = fakeAi({ lenses: () => wrap({ lenses: [lens('L1'), lens('L2', { theory: '完全虚构的理论' })], crossLinks: [] }) });
    const fp = await run(ai);
    const md = firstPrinciplesMarkdown(fp);
    expect(md).toContain('多学科透视');
    expect(md).toContain('目录外，待核实');
    expect(md).toContain('本质拆解');
    expect(md).toContain('传导链');
    expect(md).toContain('**本质**');
    expect(md).toContain('回到你的需求');
    expect(md).not.toContain('undefined');
  });

  it('includes 利弊账本 and 往后看两步 when present', async () => {
    const { ai } = fakeAi(weighOverride({
      ledger: [{ option: '开店', pros: [{ point: '有收入', cites: ['F1'] }], cons: [{ point: '有房租', cites: ['F2'] }], netView: '看客流' }],
      effects: [{ order: 2, effect: '员工流动', via: ['F3'], horizon: '半年' }],
    }));
    const md = firstPrinciplesMarkdown(await run(ai));
    expect(md).toContain('利弊账本');
    expect(md).toContain('往后看两步');
  });

  it('an old analysis without the new fields shows none of the new headings and no undefined', () => {
    const old = {
      topic: 't', at: '2026-01-01T00:00:00.000Z', goal: { win: '赢', horizon: '一年', constraints: [] },
      fundamentals: [{ id: 'F1', truth: '事实', kind: '经济与供需', whyBedrock: 'w', evidence: '常识', confidence: '确定' }],
      quantities: [], assumptions: [], rebuild: [], estimate: null, conclusion: '结论', nonConsensus: [], leverage: [], firstStep: '',
      review: { issues: [], unknowns: [], confidence: '中', confidenceWhy: '', verdict: '结论' }, usage,
    } as unknown as FirstPrinciples;
    const md = firstPrinciplesMarkdown(old);
    for (const heading of ['多学科透视', '本质拆解', '回到你的需求', '利弊账本', '往后看两步']) expect(md).not.toContain(heading);
    expect(md).not.toContain('undefined');
  });
});

describe('理论检索 (scout)', () => {
  const G = new Set(['F1', 'F2', 'F3', '月租金']);
  const cand = (over: Record<string, unknown> = {}) => ({ theory: '复利', discipline: '数学与概率', claim: 'c', origin: '目录', url: '', why: 'w', uses: ['F1'], ...over });
  const outside = (over: Record<string, unknown> = {}) => cand({ theory: '虚构理论甲', discipline: '经济学', origin: '某某，1990', claim: '一条外部理论', ...over });

  it('a catalogue theory is canonicalised to the catalogue name, discipline and claim, with origin 目录; lower-case citations are normalised', () => {
    const s = settleScout({ candidates: [cand({ theory: '前景理论', discipline: '经济学', uses: ['f3'] })] }, G, false);
    expect(s.candidates[0]).toMatchObject({ theory: '损失厌恶', discipline: '心理与行为科学', inCatalog: true, origin: '目录', uses: ['F3'] });
    expect(s.candidates[0]!.claim).toBe(findTheory('损失厌恶')!.claim);
  });

  it('an outside theory needs an origin that is not 目录 and a claim; otherwise it is dropped and counted', () => {
    const s = settleScout({ candidates: [
      outside({ origin: '目录' }),
      outside({ theory: '虚构理论乙', origin: '' }),
      outside({ theory: '虚构理论丙', claim: '' }),
      outside({ theory: '虚构理论丁' }),
    ] }, G, false);
    expect(s.candidates.map((c) => c.theory)).toEqual(['虚构理论丁']);
    expect(s.candidates[0]).toMatchObject({ inCatalog: false, origin: '某某，1990' });
    expect(s.dropped).toBe(3);
  });

  it('a candidate needs a valid ground id, a name and a discipline', () => {
    const s = settleScout({ candidates: [cand({ uses: ['F99'] }), cand({ theory: '', uses: ['F1'] }), cand({ discipline: '魔法学' }), cand({ theory: '复利效应', uses: ['F2'] })] }, G, false);
    expect(s.candidates.map((c) => c.theory)).toEqual(['复利']);
    expect(s.dropped).toBe(3);
  });

  it('url is kept only when a search was allowed and the url is http(s)', () => {
    const c = outside({ url: 'https://example.org/x' });
    expect(settleScout({ candidates: [c] }, G, false).candidates[0]!.url).toBeUndefined();
    expect(settleScout({ candidates: [c] }, G, true).candidates[0]!.url).toBe('https://example.org/x');
    expect(settleScout({ candidates: [outside({ url: 'ftp://x' })] }, G, true).candidates[0]!.url).toBeUndefined();
  });

  it('duplicates are dropped and counted, including an alias of a catalogue name', () => {
    const s = settleScout({ candidates: [cand(), cand({ theory: '复利效应' })] }, G, false);
    expect(s.candidates).toHaveLength(1);
    expect(s.dropped).toBe(1);
  });

  it(`at most MAX_CANDIDATES (${24}) are kept`, () => {
    expect(MAX_CANDIDATES).toBe(24);
    const many = theories.slice(0, 30).map((t) => cand({ theory: t.name, discipline: t.discipline }));
    expect(settleScout({ candidates: many }, G, false).candidates).toHaveLength(24);
  });

  it('when the scout throws (not aborted) the analysis continues without scout', async () => {
    const { ai, generate } = fakeAi({ scout: () => { throw new Error('检索超时'); } });
    const fp = await run(ai);
    expect(fp.scout).toBeUndefined();
    expect(kindsOf(generate)).toContain('rebuild');
  });

  it('when the scout throws after an abort, the error is rethrown', async () => {
    const ctrl = new AbortController();
    const { ai } = fakeAi({ scout: () => { ctrl.abort(); throw new Error('已中止'); } });
    await expect(run(ai, { signal: ctrl.signal })).rejects.toThrow('已中止');
  });

  it('with web on, the scout call gets web maxTurns 8 and a system prompt that mentions 上网搜索; with web off no call has web', async () => {
    const on = fakeAi();
    await run(on.ai, { web: true });
    const scoutOn = on.generate.mock.calls.map((c) => c[0] as any).find((c) => kindOf(c.schema) === 'scout')!;
    expect(scoutOn.web).toEqual({ maxTurns: 8 });
    expect(scoutOn.system).toContain('上网搜索');

    const off = fakeAi();
    await run(off.ai);
    for (const c of off.generate.mock.calls.map((x) => x[0] as any)) expect('web' in c).toBe(false);
  });

  it('the lens prompt contains the scouted list, and a lens naming an outside scouted theory takes its origin and url', async () => {
    const { ai, generate } = fakeAi({
      scout: () => wrap({ candidates: [outside({ url: 'https://example.org/t' })] }),
      lenses: () => wrap({ lenses: [lens('L1', { theory: '虚构理论甲', discipline: '经济学', uses: ['F3'] })], crossLinks: [] }),
    });
    const fp = await run(ai, { web: true });
    const lensCall = generate.mock.calls.map((c) => c[0] as any).find((c) => kindOf(c.schema) === 'lenses')!;
    expect(lensCall.prompt).toContain('检索到的理论');
    expect(lensCall.prompt).toContain('虚构理论甲');
    const l = fp.lenses![0]!;
    expect(l.inCatalog).toBe(false);
    expect(l.origin).toBe('某某，1990');
    expect(l.url).toBe('https://example.org/t');
  });

  it('markdown shows 检索到的理论 with * on outside theories; origin with url shows 出处 and the url; origin without url shows 待核实', () => {
    const base = firstPrinciplesMarkdown({
      topic: 't', at: '', goal: { win: '', horizon: '', constraints: [] },
      fundamentals: [{ id: 'F1', truth: '事实', kind: '经济与供需', whyBedrock: 'w', evidence: '常识', confidence: '确定' }],
      quantities: [], assumptions: [], rebuild: [], estimate: null, conclusion: '结论', nonConsensus: [], leverage: [], firstStep: '',
      review: { issues: [], unknowns: [], confidence: '中', confidenceWhy: '', verdict: '结论' }, usage,
      scout: { candidates: [{ theory: '复利', discipline: '数学与概率', claim: 'c', inCatalog: true, origin: '目录', why: 'w', uses: ['F1'] }, { theory: '虚构理论甲', discipline: '经济学', claim: 'c', inCatalog: false, origin: '某某，1990', url: 'https://example.org/t', why: 'w', uses: ['F1'] }], searched: true, dropped: 0 },
      lenses: [
        { id: 'L1', discipline: '经济学', theory: '虚构理论甲', inCatalog: false, origin: '某某，1990', url: 'https://example.org/t', mechanism: 'm', application: 'a', uses: ['F1'], implication: 'i', direction: '不利' },
        { id: 'L2', discipline: '经济学', theory: '虚构理论乙', inCatalog: false, origin: '某某，2000', mechanism: 'm', application: 'a', uses: ['F1'], implication: 'i', direction: '不利' },
      ],
    } as unknown as FirstPrinciples);
    expect(base).toContain('检索到的理论');
    expect(base).toContain('虚构理论甲*');
    expect(base).not.toContain('复利*');
    expect(base).toContain('出处：某某，1990 https://example.org/t');
    expect(base).toContain('出处：某某，2000，待核实');
    expect(base).not.toContain('undefined');
  });
});

describe('retry of decompose and rebuild', () => {
  const MODEL = { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' as const };
  const failOnce = (code: string) => {
    let n = 0;
    return (opts: any) => { if (n++ === 0) throw new AiError(code, 'x'); return wrap(kindOf(opts.schema) === 'decompose' ? structuredClone(DECOMPOSE) : structuredClone(REBUILD)); };
  };

  it('rebuild throws CLAUDE_CLI_FAILED once and succeeds on retry, with the same model both times', async () => {
    const { ai, generate } = fakeAi({ rebuild: failOnce('CLAUDE_CLI_FAILED') });
    const fp = await run(ai, { model: MODEL });
    expect(fp.rebuild.length).toBeGreaterThan(0);
    const rebuildCalls = generate.mock.calls.map((c) => c[0] as any).filter((c) => kindOf(c.schema) === 'rebuild');
    expect(rebuildCalls).toHaveLength(2);
    expect(rebuildCalls[0].model).toEqual(MODEL);
    expect(rebuildCalls[1].model).toEqual(MODEL);
  });

  it('decompose failing twice with the same code rejects with that error after exactly two calls', async () => {
    const { ai, generate } = fakeAi({ decompose: () => { throw new AiError('MODEL_INCOMPLETE', '输出不完整'); } });
    await expect(run(ai)).rejects.toThrow('输出不完整');
    expect(generate.mock.calls.filter((c) => kindOf((c[0] as any).schema) === 'decompose')).toHaveLength(2);
  });

  it('a non-retryable code (PROVIDER_AUTH) is not retried: one call, then rejects', async () => {
    const { ai, generate } = fakeAi({ decompose: () => { throw new AiError('PROVIDER_AUTH', '未登录'); } });
    await expect(run(ai)).rejects.toThrow('未登录');
    expect(generate.mock.calls.filter((c) => kindOf((c[0] as any).schema) === 'decompose')).toHaveLength(1);
  });

  it('an aborted signal is not retried', async () => {
    const ctrl = new AbortController();
    const { ai, generate } = fakeAi({ rebuild: () => { ctrl.abort(); throw new AiError('CLAUDE_CLI_FAILED', '已中止'); } });
    await expect(run(ai, { signal: ctrl.signal })).rejects.toThrow('已中止');
    expect(generate.mock.calls.filter((c) => kindOf((c[0] as any).schema) === 'rebuild')).toHaveLength(1);
  });
});

// Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call.
describe('权衡 (weigh) call', () => {
  const MODEL = { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' as const };
  const weighCalls = (generate: { mock: { calls: any[][] } }) => generate.mock.calls.map((c) => c[0] as any).filter((c) => kindOf(c.schema) === 'weigh');

  it('weigh failing twice with a retryable code leaves the analysis complete without those sections, conclusion intact', async () => {
    const { ai, generate } = fakeAi({ weigh: () => { throw new AiError('CLAUDE_CLI_FAILED', '权衡失败'); } });
    const fp = await run(ai);
    expect(weighCalls(generate)).toHaveLength(2);
    expect(fp.ledger).toEqual([]);
    expect(fp.effects).toEqual([]);
    expect(fp.backToNeed).toBeUndefined();
    expect(fp.conclusion).toBe(REBUILD.conclusion);
    expect(fp.rebuild.length).toBeGreaterThan(0);
  });

  it('weigh failing once is retried with the same model and its sections are present', async () => {
    let n = 0;
    const { ai, generate } = fakeAi({ weigh: () => { if (n++ === 0) throw new AiError('CLAUDE_CLI_FAILED', '偶发'); return wrap(structuredClone(WEIGH)); } });
    const fp = await run(ai, { model: MODEL });
    const calls = weighCalls(generate);
    expect(calls).toHaveLength(2);
    expect(calls[0].model).toEqual(MODEL);
    expect(calls[1].model).toEqual(MODEL);
    expect(fp.backToNeed?.answer).toBe(WEIGH.backToNeed.answer);
  });

  it('the weigh prompt contains the drafted conclusion and the essence text', async () => {
    const { ai, generate } = fakeAi();
    await run(ai);
    const prompt = weighCalls(generate)[0]!.prompt;
    expect(prompt).toContain(`结论：${REBUILD.conclusion}`);
    expect(prompt).toContain('本质拆解');
    expect(prompt).toContain(ESSENCE.core);
  });

  it('an aborted signal during weigh rethrows', async () => {
    const ctrl = new AbortController();
    const { ai } = fakeAi({ weigh: () => { ctrl.abort(); throw new AiError('CLAUDE_CLI_FAILED', '已中止'); } });
    await expect(run(ai, { signal: ctrl.signal })).rejects.toThrow('已中止');
  });
});

describe('rebuild: slim last attempt, estimate inputs, lens id clashes', () => {
  const MODEL = { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' as const };
  const rebuildCalls = (generate: { mock: { calls: any[][] } }) => generate.mock.calls.map((c) => c[0] as any).filter((c) => kindOf(c.schema) === 'rebuild');

  it('rebuild failing CLAUDE_CLI_FAILED twice then succeeding: the third call uses the slim schema, same model, estimate null', async () => {
    let n = 0;
    const { ai, generate } = fakeAi({ rebuild: () => { if (n++ < 2) throw new AiError('CLAUDE_CLI_FAILED', 'x'); return wrap(structuredClone(REBUILD)); } });
    const fp = await run(ai, { model: MODEL });
    const calls = rebuildCalls(generate);
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => JSON.stringify(c.model) === JSON.stringify(MODEL))).toBe(true);
    expect('premortem' in calls[2].schema.properties).toBe(false);
    expect('estimate' in calls[2].schema.properties).toBe(false);
    expect(kindOf(calls[2].schema)).toBe('rebuild');
    expect(fp.estimate).toBeNull();
    expect(fp.rebuild.length).toBeGreaterThan(0);
  });

  it('rebuild failing three times rejects', async () => {
    const { ai, generate } = fakeAi({ rebuild: () => { throw new AiError('CLAUDE_CLI_FAILED', '三次都失败'); } });
    await expect(run(ai)).rejects.toThrow('三次都失败');
    expect(rebuildCalls(generate)).toHaveLength(3);
  });

  it('PROVIDER_AUTH on rebuild: exactly one rebuild call, no slim attempt', async () => {
    const { ai, generate } = fakeAi({ rebuild: () => { throw new AiError('PROVIDER_AUTH', '未登录'); } });
    await expect(run(ai)).rejects.toThrow('未登录');
    expect(rebuildCalls(generate)).toHaveLength(1);
    expect(rebuildCalls(generate).every((c) => 'premortem' in c.schema.properties)).toBe(true);
  });

  it('an estimate input with a numeric value becomes a string; a missing source becomes 未注明', async () => {
    const { ai } = fakeAi(rebuildOverride({ estimate: {
      formula: 'x × y', result: '6', sensitivity: 'x',
      inputs: [{ name: 'x', value: 3, source: '用户提供' }, { name: 'y', value: '2' }],
    } }));
    const fp = await run(ai);
    expect(fp.estimate!.inputs).toEqual([
      { name: 'x', value: '3', source: '用户提供' },
      { name: 'y', value: '2', source: '未注明' },
    ]);
  });

  // Spec change 2026-11-18: a lens whose id is missing or repeated falls back to its position, or the next free number.
  it('lenses with a repeated id are all kept with unique ids; the first keeps L2', async () => {
    const { ai } = fakeAi(lensesOverride([lens('L2'), lens('L2'), lens('L3')]));
    const fp = await run(ai);
    const ids = fp.lenses!.map((l) => l.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]).toBe('L2');
  });
});
