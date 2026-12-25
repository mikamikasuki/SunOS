import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';
import { adjudicationText, checkedBaseRate, checkedOpportunities, enforceScrutiny, type AdjudicatedClaim } from '../../apps/server/src/research/adjudicate.js';
import { groundingRules, realityDigest, researchReality } from '../../apps/server/src/research/reality.js';
import { realityEvidenceText } from '../../apps/server/src/research/reality-review.js';
import { admissibleOptimism, decisionContext } from '../../apps/server/src/thinking/decision.js';

// Evidence adjudication works the same in any field: the cases below are deliberately not about data science.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
const claim = (over: Partial<AdjudicatedClaim>): AdjudicatedClaim => ({
  claim: '加盟奶茶店一年回本', producer: '品牌招商页', measuredAt: '2026', proximity: '营销或有利益', consequences: '多数加盟店第二年仍在营业', consequenceCheck: '亲历者普遍反映一年内关店',
  counterEvidence: '多位加盟商复盘亏损 20-40 万（小红书，2026）', finding: '多数加盟店 2-3 年以上才回本，不少一年内关店', tilt: 'optimistic', status: 'confirmed', use: '作为事实', ...over,
});

describe('evidence adjudication', () => {
  it('puts the asymmetric scrutiny rules into the planning rules every map stage uses', () => {
    expect(groundingRules).toContain('乐观结果天然被高估');
    expect(groundingRules).toContain('权威不等于正确');
    // S47: unproven inferences were written as firmly as data.
    expect(groundingRules).toContain('分清证据和推断');
    expect(groundingRules).toContain('单个个例不能称为「下四分位」');
  });

  it('never confirms a claim that rests only on a party with a stake', () => {
    expect(enforceScrutiny(claim({})).status).toBe('unreliable');
  });

  it('holds optimistic claims to a higher bar than pessimistic ones', () => {
    // A journalist's retelling of an optimistic number is not enough, however reputable the outlet.
    expect(enforceScrutiny(claim({ claim: '新能源车销售月入过万', proximity: '二手转述' })).status).toBe('unverified');
    // An optimistic claim with outcome statistics but no refutation search is not confirmed either.
    expect(enforceScrutiny(claim({ proximity: '官方或大样本统计', counterEvidence: '' })).status).toBe('unverified');
    expect(enforceScrutiny(claim({ proximity: '官方或大样本统计' })).status).toBe('confirmed');
    // A refutation that cites nothing checkable does not count as a search.
    expect(enforceScrutiny(claim({ proximity: '官方或大样本统计', counterEvidence: '也有人不同意' })).status).toBe('unverified');
    expect(enforceScrutiny(claim({ proximity: '官方或大样本统计', counterEvidence: '未找到' })).status).toBe('confirmed');
    // The same weak sourcing is accepted for a pessimistic outcome, which is reported as a risk.
    expect(enforceScrutiny(claim({ claim: '考公上岸率不到 2%', proximity: '二手转述', tilt: 'pessimistic' })).status).toBe('confirmed');
  });

  it('anchors on a base rate only when it has a number and a checkable source', () => {
    expect(checkedBaseRate({ referenceClass: '新开茶饮店', rate: '约 30% 一年内关店', source: '窄门餐眼，2025' })).toMatchObject({ rate: '约 30% 一年内关店' });
    expect(checkedBaseRate({ referenceClass: '新账号', rate: '未找到', source: '' })).toBeNull();
    expect(checkedBaseRate({ referenceClass: '新账号', rate: '很多人失败', source: '小红书，2026' })).toBeNull();
    expect(checkedBaseRate({ referenceClass: '新账号', rate: '约 5%', source: '业内人士说' })).toBeNull();
    expect(checkedBaseRate(undefined)).toBeNull();
    const base = { asOf: '2026-11-06', claims: [enforceScrutiny(claim({}))], worstCase: 'w', opportunities: [], summary: 's' };
    expect(adjudicationText({ ...base, baseRate: { referenceClass: '新开茶饮店', rate: '约 30%', source: '窄门餐眼，2025' } })).toContain('先从这个比例出发');
    expect(adjudicationText({ ...base, baseRate: null })).toContain('不要用个例或帖子数量估计比例');
  });

  it('keeps good news only when it cites checkable evidence', () => {
    expect(checkedOpportunities([
      { point: '考研总报名人数连续下降', evidence: '教育部，2023-2026 年 474 万降至 343 万', support: '直接证明', condition: '非名校热门专业' },
      { point: '新能源车销售很有前景', evidence: '行业普遍认为', support: '直接证明', condition: '' },
      { point: '头部品牌回本更稳', evidence: '古茗新开店日均 GMV 低于老店（2024）', support: '间接推测', condition: '' },
      { point: '没有标注支持程度', evidence: '2026 年数据', condition: '' },
    ]).map((o) => [o.point, o.support])).toEqual([['考研总报名人数连续下降', '直接证明'], ['头部品牌回本更稳', '间接推测'], ['没有标注支持程度', '间接推测']]);
    expect(checkedOpportunities(undefined)).toEqual([]);
  });

  it('does not confirm optimism resting on old or undated data, but accepts old data for bad outcomes', () => {
    const solid = { proximity: '官方或大样本统计' as const };
    expect(enforceScrutiny(claim({ ...solid, measuredAt: '2025-06' }), '2026-11-06').status).toBe('confirmed');
    expect(enforceScrutiny(claim({ ...solid, measuredAt: '2023 年' }), '2026-11-06')).toMatchObject({ status: 'unverified', use: expect.stringContaining('2023') });
    expect(enforceScrutiny(claim({ ...solid, measuredAt: '不明' }), '2026-11-06').status).toBe('unverified');
    expect(enforceScrutiny(claim({ ...solid, measuredAt: '2022', tilt: 'pessimistic' }), '2026-11-06').status).toBe('confirmed');
  });

  it('treats a personal story with something to sell as marketing', () => {
    expect(enforceScrutiny(claim({ proximity: '亲历或一手交易数据', stake: true })).status).toBe('unreliable');
    expect(adjudicationText({ asOf: 'x', claims: [enforceScrutiny(claim({ proximity: '亲历或一手交易数据', stake: true }))], baseRate: null, worstCase: '', opportunities: [], summary: '' })).toContain('说话人有利益】');
    expect(enforceScrutiny(claim({ proximity: '亲历或一手交易数据', stake: false })).status).toBe('confirmed');
    // A seller admitting a bad outcome is still a bad outcome.
    expect(enforceScrutiny(claim({ proximity: '亲历或一手交易数据', stake: true, tilt: 'pessimistic' })).status).toBe('confirmed');
  });

  it('writes the tested finding, not the original wording, as the fact for a confirmed claim', () => {
    // S43: 「签证门槛低，拿到工作就能办下来」 was confirmed with a finding saying the opposite; the wrong wording must not be
    // presented as a fact even when the model mislabels it.
    const text = adjudicationText({ asOf: 'x', baseRate: null, worstCase: '', opportunities: [], summary: '', claims: [
      claim({ claim: '签证门槛低，拿到工作就能办下来', finding: '签证需要雇主担保且职务要匹配', tilt: 'pessimistic', status: 'confirmed', proximity: '官方或大样本统计' }),
    ] });
    expect(text).toContain('】签证需要雇主担保且职务要匹配（原说法：签证门槛低，拿到工作就能办下来）');
  });

  it('treats a claim without a tilt as optimistic', () => {
    const { tilt, ...rest } = claim({ proximity: '二手转述' });
    expect(enforceScrutiny(rest as AdjudicatedClaim).status).toBe('unverified');
  });

  it('turns verdicts into usage rules, with the bad case', () => {
    const text = adjudicationText({ asOf: '2026-11-06', claims: [enforceScrutiny(claim({}))], baseRate: null, worstCase: '下四分位的加盟商一年内关店，亏掉全部投入', opportunities: [{ point: '社区店租金低', evidence: '亲历者账本（小红书，2026）', condition: '有稳定社区客流' }] as any, summary: '招商数据经不起检验' });
    expect(text).toContain('【推测】社区店租金低');
    expect(text).toContain('需要自己核实');
    expect(text).toContain('社区店租金低');
    expect(text).toContain('【经不起检验，不得作为依据，乐观说法】加盟奶茶店一年回本');
    expect(text).toContain('较坏情况：下四分位的加盟商一年内关店');
    expect(text).toContain('检验后的真实情况：多数加盟店 2-3 年以上才回本');
    expect(text).toContain('不要照抄原说法');
    expect(text).toContain('只有【可作事实】的原说法能当事实写');
    expect(adjudicationText(undefined)).toBe('');
  });

  it('runs after the research, searches for refutations, and reaches every writer', async () => {
    const calls: any[] = [];
    const report = { firstPrinciples: '加盟店的利润被加盟费和供应链抽走', beliefs: [{ belief: '加盟奶茶店一年回本', verdict: '部分成立', reality: '招商页称 12 个月回本', evidence: [{ platform: '品牌官网', point: '12 个月回本' }] }], markets: [], signals: [], voices: [{ platform: '小红书', gist: '开了 8 个月关店', stance: '反对' }], implications: [], caveats: [], platforms: ['小红书'] };
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      calls.push(req);
      if (req.system?.includes('不迷信权威')) return reply({ claims: [claim({})], worstCase: '一年内关店，亏掉 30 万', opportunities: [], summary: '回本说法来自招商方' }) as any;
      return reply(req.web ? report : { zh: ['奶茶加盟 亏损'], en: ['bubble tea franchise regret'], beliefs: ['加盟奶茶店一年回本'], options: [] }) as any;
    });
    const r = await researchReality(t.ctx.ai, { question: '要不要加盟奶茶店', fetcher: (async () => new Response('{"hits":[]}')) as any });
    spy.mockRestore();
    const judge = calls.find((c) => c.system?.includes('不迷信权威'));
    expect(judge.web).toBeTruthy();
    expect(judge.prompt).toContain('加盟奶茶店一年回本');
    expect(judge.prompt).toContain('开了 8 个月关店');
    expect(judge.system).toContain('乐观结果天然被高估');
    expect(calls[0].schema.properties.zh.description).toContain('坏结果');
    expect(r.adjudication?.claims[0].status).toBe('unreliable');
    for (const text of [realityDigest(r), realityEvidenceText(r)]) {
      expect(text).toContain('【经不起检验，不得作为依据');
      expect(text).toContain('较坏情况：一年内关店');
    }
    // Chat gets a compact version: statuses and findings, without the provenance analysis.
    const compact = realityDigest(r, { compact: true });
    expect(compact).toContain('【经不起检验】加盟奶茶店一年回本 → 多数加盟店 2-3 年以上才回本');
    expect(compact).toContain('较坏情况：一年内关店');
    expect(compact).not.toContain('后果检验');
    expect(compact.length).toBeLessThan(realityDigest(r).length);
  });

  it('keeps the research when adjudication fails, and says the claims are untested', async () => {
    const report = { firstPrinciples: 'x', beliefs: [{ belief: 'b', verdict: '成立', reality: 'r', evidence: [] }], markets: [], signals: [], voices: [], implications: [], caveats: [] };
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.system?.includes('不迷信权威')) throw new Error('timeout');
      return reply(req.web ? report : { zh: [], en: [], beliefs: [], options: [] }) as any;
    });
    const r = await researchReality(t.ctx.ai, { question: 'q', fetcher: (async () => new Response('{"hits":[]}')) as any });
    spy.mockRestore();
    expect(r.adjudication).toBeUndefined();
    expect(r.caveats.join()).toContain('证据裁决没有完成');
  });
});

describe('optimism in the chat reality check', () => {
  const base = { claim: 'c', reality: 'r', source: 's', date: '2026', stake: false } as const;
  it('admits optimistic evidence only when it is close to the outcome, disinterested and refutation-checked', () => {
    expect(admissibleOptimism({ ...base, dataType: '转述', tilt: 'optimistic', counter: '未找到' })).toBe(false);
    expect(admissibleOptimism({ ...base, dataType: '官方统计', tilt: 'optimistic', counter: '' })).toBe(false);
    expect(admissibleOptimism({ ...base, dataType: '官方统计', tilt: 'optimistic', stake: true, counter: '未找到' })).toBe(false);
    expect(admissibleOptimism({ ...base, dataType: '官方统计', tilt: 'optimistic', counter: '未找到' })).toBe(true);
    expect(admissibleOptimism({ ...base, dataType: '亲历者', tilt: 'pessimistic' })).toBe(true);
    // Old or undated good news is not current; old bad news still counts as a risk.
    expect(admissibleOptimism({ ...base, date: '2023', dataType: '官方统计', tilt: 'optimistic', counter: '未找到' }, '2026-11-06')).toBe(false);
    expect(admissibleOptimism({ ...base, date: '', dataType: '官方统计', tilt: 'optimistic', counter: '未找到' }, '2026-11-06')).toBe(false);
    expect(admissibleOptimism({ ...base, date: '2025-08', dataType: '官方统计', tilt: 'optimistic', counter: '未找到' }, '2026-11-06')).toBe(true);
    expect(admissibleOptimism({ ...base, date: '2021', dataType: '亲历者', tilt: 'pessimistic' }, '2026-11-06')).toBe(true);
  });

  it('marks failed optimism and bad outcomes in the context, and plans for the bad case', () => {
    const ctx = decisionContext({ kind: 'market', situationKnown: true, decisive: ['每岗投递数'], analysis: '', evidenceNote: '', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, evidence: [
      { ...base, claim: '考公上岸容易', dataType: '转述', tilt: 'optimistic', counter: '报录比 60:1（国家公务员局，2026）' },
      { ...base, claim: '三年没上岸', dataType: '亲历者', tilt: 'pessimistic' },
    ] });
    expect(ctx).toContain('考公上岸容易');
    expect(ctx).toMatch(/考公上岸容易[^\n]*未通过检验/);
    expect(ctx).toContain('反面证据：报录比 60:1');
    expect(ctx).toMatch(/三年没上岸[^\n]*坏结果/);
    expect(ctx).toContain('规划按较坏情况做');
    expect(ctx).toContain('没有找到同类整体的成功率或失败率');
    expect(ctx).toContain('告诉他怎么自己算出来');
    const anchored = decisionContext({ kind: 'market', situationKnown: true, decisive: [], analysis: '', evidenceNote: '', usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, evidence: [{ ...base, dataType: '官方统计' }], baseRate: { referenceClass: '教师编考生', rate: '约 3% 上岸', source: '某省人事考试网，2026' } });
    expect(anchored).toContain('同类整体结果（先验）：教师编考生：约 3% 上岸');
  });
});

describe('evidence adjudication as a workflow step', () => {
  it('checks a research report and hands only the verdicts to the writing step', async () => {
    const graph = { nodes: [
      { id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} },
      { id: 'research', type: 'research', name: '研究', position: { x: 0, y: 100 }, config: { question: '加盟奶茶店能不能一年回本' } },
      { id: 'check', type: 'verify', name: '证据裁决', position: { x: 0, y: 200 }, config: { text: '{{research.report}}', question: '加盟奶茶店能不能一年回本' } },
      { id: 'write', type: 'llm', name: '写建议', position: { x: 0, y: 300 }, config: { prompt: '根据裁决写建议：{{check.text}}' } },
    ], edges: [{ id: 'e1', source: 'trigger', target: 'research' }, { id: 'e2', source: 'research', target: 'check' }, { id: 'e3', source: 'check', target: 'write' }] };
    const w = (await t.call('POST', '/api/workflows', { name: '核查后再写', description: '', icon: 'x', graph, trigger: { type: 'manual' } })).body;
    const seen: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      seen.push(req);
      if (req.system?.includes('不迷信权威')) return reply({ claims: [claim({})], baseRate: null, worstCase: '半年亏掉 15 万', opportunities: [], summary: '回本说法来自招商方' }) as any;
      if (req.feature === 'workflows.research') return reply({ report: '据招商页，40 万加盟奶茶店一年内回本很常见。[1]', sources: [{ title: '招商页', url: 'https://example.com' }] }) as any;
      return reply('建议文字') as any;
    });
    const run = await waitForRun(t, (await t.call('POST', `/api/workflows/${w.id}/run`, {})).body.runId);
    spy.mockRestore();
    expect(run.status).toBe('succeeded');
    const judge = seen.find((r) => r.system?.includes('不迷信权威'));
    expect(judge.web).toBeTruthy();
    expect(judge.prompt).toContain('一年内回本很常见');
    const check = run.steps.find((s: any) => s.nodeId === 'check').output;
    expect(check.rejected).toEqual(['加盟奶茶店一年回本']);
    expect(check.text).toContain('【经不起检验】加盟奶茶店一年回本 → 多数加盟店 2-3 年以上才回本');
    expect(seen.find((r) => r.prompt?.startsWith('根据裁决写建议')).prompt).toContain('较坏情况：半年亏掉 15 万');
  });

  it('refuses to run on empty input', async () => {
    const graph = { nodes: [
      { id: 'trigger', type: 'trigger', name: '开始', position: { x: 0, y: 0 }, config: {} },
      { id: 'check', type: 'verify', name: '证据裁决', position: { x: 0, y: 100 }, config: { text: '' } },
    ], edges: [{ id: 'e1', source: 'trigger', target: 'check' }] };
    const w = (await t.call('POST', '/api/workflows', { name: '空', description: '', icon: 'x', graph, trigger: { type: 'manual' } })).body;
    const run = await waitForRun(t, (await t.call('POST', `/api/workflows/${w.id}/run`, {})).body.runId);
    expect(run.status).toBe('failed');
  });
});
