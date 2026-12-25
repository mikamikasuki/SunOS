import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { compareTwoPaths, principleNames, settleTwoPaths, twoPathsMarkdown, type TwoPaths } from '../../apps/server/src/thinking/two-paths.js';
import { rows } from '../../apps/server/src/db.js';
import { setupTestApp, type TestApp } from './helpers.js';

// 两条路: the pure settlement rules, the comparison with a stubbed model, the map API and the chat command. No real
// model calls; the database (for the API and chat parts) is an isolated throwaway one.

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

/** A complete, fair comparison as the model would return it (raw, before settlement). */
const FAIR = (): any => ({
  conventional: {
    choice: '进大厂做后端开发', why: '工作稳定，身边的人都这么选', outcome: '三年后成为中级工程师，薪资稳步上涨',
    horizon: '3 年', pros: ['收入稳定', '有成熟的培养体系'], cons: ['成长速度可能较慢', '容易被流程束缚'], evidence: [],
  },
  sunxue: {
    choice: '去创业公司做产品开发', why: '按非对称竞争和长期复利的原则', outcome: '一年内积累出可复用的完整项目经历',
    horizon: '1-2 年', pros: ['成长快', '接触完整业务'], cons: ['收入不稳定', '公司可能倒闭'], evidence: [],
    principles: ['非对称竞争', '长期复利主义'],
  },
  same: false,
  difference: '对成长速度和风险承受力的判断不同',
  conventionalWins: '如果近期需要稳定现金流还房贷或学费，大厂更好',
  firstStep: '本周找两位创业公司的人聊一聊，看他们的真实工作内容',
});

const QUESTION = '毕业后进大厂还是去创业公司';

// ---------------------------------------------------------------------------------------------------------------------
// Part A: settlement rules
// ---------------------------------------------------------------------------------------------------------------------
describe('settleTwoPaths', () => {
  it('accepts a complete, fair comparison, trims the fields and reports same false', () => {
    const raw = FAIR();
    raw.conventional.choice = '  进大厂做后端开发  ';
    raw.difference = '  判断不同  ';
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.question).toBe(QUESTION);
    expect(r.value.conventional.choice).toBe('进大厂做后端开发');
    expect(r.value.difference).toBe('判断不同');
    expect(r.value.same).toBe(false);
    expect(r.value.sunxue.principles).toEqual(['非对称竞争', '长期复利主义']);
    expect(r.value.conventional.pros).toEqual(['收入稳定', '有成熟的培养体系']);
  });

  it('rejects a conventional side with no pros, mentioning 传统路径 and 好处', () => {
    const raw = FAIR();
    raw.conventional.pros = [];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problem).toContain('传统路径');
    expect(r.problem).toContain('好处');
  });

  it('rejects a sunxue side with no cons, mentioning 孙学路径 and 代价', () => {
    const raw = FAIR();
    raw.sunxue.cons = [];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problem).toContain('孙学路径');
    expect(r.problem).toContain('代价');
  });

  it('rejects a conventional side with no cons, and a sunxue side with no pros', () => {
    const noConventionalCons = FAIR();
    noConventionalCons.conventional.cons = [];
    expect(settleTwoPaths(noConventionalCons, QUESTION, 0).ok).toBe(false);

    const noSunxuePros = FAIR();
    noSunxuePros.sunxue.pros = [];
    expect(settleTwoPaths(noSunxuePros, QUESTION, 0).ok).toBe(false);
  });

  it('rejects a missing choice or outcome on either side, and a missing horizon', () => {
    for (const path of ['conventional', 'sunxue'] as const) {
      const noChoice = FAIR(); noChoice[path].choice = '';
      expect(settleTwoPaths(noChoice, QUESTION, 0).ok).toBe(false);
      const noOutcome = FAIR(); noOutcome[path].outcome = '  ';
      expect(settleTwoPaths(noOutcome, QUESTION, 0).ok).toBe(false);
    }
    const noHorizon = FAIR(); noHorizon.sunxue.horizon = '';
    const r = settleTwoPaths(noHorizon, QUESTION, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toContain('多久之后');
  });

  it('rejects sunxue principles that are empty, or contain only names outside the eight', () => {
    const empty = FAIR(); empty.sunxue.principles = [];
    expect(settleTwoPaths(empty, QUESTION, 0).ok).toBe(false);

    const onlyInvalid = FAIR(); onlyInvalid.sunxue.principles = ['反共识', '本质是赢'];
    const r = settleTwoPaths(onlyInvalid, QUESTION, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toContain('原则');
  });

  it('keeps only valid principle names, de-duplicated, at most three', () => {
    const raw = FAIR();
    raw.sunxue.principles = ['反共识', '现实主义', '现实主义', '第一性原理', '本质是赢', '结构性思维', '非对称竞争'];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.sunxue.principles).toEqual(['现实主义', '第一性原理', '结构性思维']);
  });

  it('principleNames is exactly the eight principles', () => {
    expect([...principleNames].sort()).toEqual([
      '现实主义', '第一性原理', '动态发展观', '结构性思维', '非对称竞争', '长期复利主义', '实践检验论', '自我革命',
    ].sort());
    expect(principleNames).toHaveLength(8);
  });

  it('identical choice text differing only in spaces and punctuation is accepted with same true, even when raw.same is false', () => {
    const raw = FAIR();
    raw.same = false;
    raw.conventional.choice = '进大厂';
    raw.sunxue.choice = '进 大厂。';
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.same).toBe(true);
  });

  // Spec change 2026-11-16: this used to be rejected. In the live evaluation the model twice said 「same」 for one choice
  // phrased two ways (paying full social insurance) and the comparison was thrown away. The model's finding is kept.
  it('raw.same true is accepted even when the two sides word the choice differently', () => {
    const raw = FAIR();
    raw.same = true;
    raw.conventional.choice = '按规定全额缴纳五险一金';
    raw.sunxue.choice = '不申请放弃，让公司照常足额缴纳社保和公积金';
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.same).toBe(true);
  });

  it('rejects a blank conventionalWins and a blank difference', () => {
    const noWins = FAIR(); noWins.conventionalWins = '   ';
    expect(settleTwoPaths(noWins, QUESTION, 0).ok).toBe(false);
    const noDiff = FAIR(); noDiff.difference = '';
    expect(settleTwoPaths(noDiff, QUESTION, 0).ok).toBe(false);
  });

  it('keeps only valid evidence citations with three items: [1, 3, 7, 0, -1, 2.5, "2"] gives [1, 3, 2]', () => {
    const raw = FAIR();
    raw.conventional.evidence = [1, 3, 7, 0, -1, 2.5, '2'];
    raw.sunxue.evidence = [3, 3];
    const r = settleTwoPaths(raw, QUESTION, 3);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.conventional.evidence).toEqual([1, 3, 2]);
      expect(r.value.sunxue.evidence).toEqual([3]);
    }
  });

  it('with evidenceCount 0 every citation is removed', () => {
    const raw = FAIR();
    raw.conventional.evidence = [1, 2];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.conventional.evidence).toEqual([]);
  });

  it('caps pros and cons at four items, drops non-string items and cuts over-long strings', () => {
    const raw = FAIR();
    raw.conventional.pros = ['好处一', 123, null, {}, '好处二', '好处三', '好处四', '好处五'];
    raw.sunxue.cons = ['代价一', '代价二', '代价三', '代价四', '代价五', '代价六'];
    raw.sunxue.choice = 'x'.repeat(300);
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.conventional.pros).toEqual(['好处一', '好处二', '好处三', '好处四']);
    expect(r.value.sunxue.cons).toHaveLength(4);
    expect(r.value.sunxue.choice).toHaveLength(200);
  });

  it('raw null, a string or an array is rejected without throwing', () => {
    for (const raw of [null, undefined, '一段文字', ['a', 'b']]) {
      expect(() => settleTwoPaths(raw, QUESTION, 0)).not.toThrow();
      expect(settleTwoPaths(raw, QUESTION, 0).ok).toBe(false);
    }
  });

  it('twoPathsMarkdown contains both choices, 推断 for the side without evidence, 依据 for the side with it, and never undefined or NaN', () => {
    const raw = FAIR();
    raw.sunxue.evidence = [1];
    const r = settleTwoPaths(raw, QUESTION, 1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const md = twoPathsMarkdown(r.value as TwoPaths);
    expect(md).toContain('进大厂做后端开发');
    expect(md).toContain('去创业公司做产品开发');
    expect(md).toContain('推断');
    expect(md).toContain('依据 1');
    expect(md).not.toContain('undefined');
    expect(md).not.toContain('NaN');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Part B: compareTwoPaths with a stubbed model
// ---------------------------------------------------------------------------------------------------------------------
describe('compareTwoPaths', () => {
  /** A fake AiService whose generate answers from the queue, in order. */
  const fakeAi = (replies: unknown[]) => {
    const generate = vi.fn(async () => {
      const next = replies.shift();
      if (next === undefined) throw new Error('unexpected extra model call');
      return wrap(next);
    });
    return { ai: { generate } as any, generate };
  };

  it('a first unfair reply followed by a fair one returns the second, and the second prompt carries the rejection reason', async () => {
    const unfair = FAIR(); unfair.conventional.pros = [];
    const { ai, generate } = fakeAi([unfair, FAIR()]);
    const result = await compareTwoPaths(ai, { question: QUESTION, feature: 'test.twoPaths' });
    expect(result.conventional.choice).toBe('进大厂做后端开发');
    expect(generate).toHaveBeenCalledTimes(2);
    const second = (generate.mock.calls[1]![0] as any).prompt as string;
    expect(second).toContain('传统路径没有写出任何好处');
  });

  it('two unfair replies throw with code TWO_PATHS_UNFAIR after exactly two model calls, never three', async () => {
    const bad1 = FAIR(); bad1.conventional.pros = [];
    const bad2 = FAIR(); bad2.sunxue.cons = [];
    const { ai, generate } = fakeAi([bad1, bad2, FAIR()]);
    await expect(compareTwoPaths(ai, { question: QUESTION, feature: 'test.twoPaths' })).rejects.toMatchObject({ code: 'TWO_PATHS_UNFAIR' });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('calls the model with lens none and passes the evidence numbered in the prompt', async () => {
    const { ai, generate } = fakeAi([FAIR()]);
    await compareTwoPaths(ai, { question: QUESTION, evidence: ['毕业生起薪中位数 12000 元', '创业公司一年存活率 40%'], feature: 'test.twoPaths' });
    const call = generate.mock.calls[0]![0] as any;
    expect(call.lens).toBe('none');
    expect(call.prompt).toContain('1. 毕业生起薪中位数 12000 元');
    expect(call.prompt).toContain('2. 创业公司一年存活率 40%');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Parts C and D need the database: the map API and the chat command.
// ---------------------------------------------------------------------------------------------------------------------
let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_two_paths' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

/** Stubs ai.generate: a comparison request (its schema has `conventional`) gets `comparison`, anything else a plain reply. */
function stubModel(comparison: () => any = () => wrap(FAIR())) {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (opts: any) => {
    if ('conventional' in (opts.schema?.properties ?? {})) return comparison();
    return wrap({ reply: '好的', proposals: [], lookups: [] });
  }) as any;
}

const errorCode = (body: any) => body?.code ?? body?.error?.code;

async function createMap(kind: 'knowledge' | 'mind', title: string) {
  const res = await t.call('POST', '/api/maps', { kind, title, description: '毕业后的选择' });
  expect(res.status).toBe(200);
  return res.body.map.id as string;
}

/** A knowledge map whose atlas intent is 「decide」, so the comparison has a decision to work on. */
async function createDecideMap(title = '毕业后怎么选') {
  const id = await createMap('knowledge', title);
  await t.db.query("UPDATE maps SET meta = jsonb_set(meta, '{atlas}', jsonb_build_object('intent', 'decide')) WHERE id=$1", [id]);
  return id;
}

describe('POST /api/maps/:id/two-paths', () => {
  it('a decide map gets 200 with both paths, and GET shows the same content as meta.twoPaths plus evidenceList', async () => {
    stubModel();
    const id = await createDecideMap();
    const res = await t.call('POST', `/api/maps/${id}/two-paths`, {});
    expect(res.status).toBe(200);
    expect(res.body.conventional.choice).toBe('进大厂做后端开发');
    expect(res.body.sunxue.choice).toBe('去创业公司做产品开发');
    expect(Array.isArray(res.body.evidenceList)).toBe(true);

    const loaded = await t.call('GET', `/api/maps/${id}`);
    expect(loaded.status).toBe(200);
    const stored = loaded.body.map.meta.twoPaths;
    expect(stored).toEqual(res.body);
    expect(Array.isArray(stored.evidenceList)).toBe(true);
  });

  it('reality signals in the map meta appear in evidenceList, and a citation [1] survives', async () => {
    stubModel(() => { const f = FAIR(); f.conventional.evidence = [1, 9]; return wrap(f); });
    const id = await createDecideMap('起薪比较');
    await t.db.query(
      "UPDATE maps SET meta = jsonb_set(meta, '{reality}', $2::jsonb) WHERE id=$1",
      [id, JSON.stringify({ signals: [{ metric: '应届生起薪中位数', value: '12000 元/月', source: '某招聘平台 2026 报告', date: '2026-03' }] })],
    );
    const res = await t.call('POST', `/api/maps/${id}/two-paths`, {});
    expect(res.status).toBe(200);
    expect(res.body.evidenceList.some((e: string) => e.includes('应届生起薪中位数'))).toBe(true);
    expect(res.body.conventional.evidence).toEqual([1]);
  });

  it('an unknown map id gets 404', async () => {
    stubModel();
    const res = await t.call('POST', '/api/maps/00000000-0000-4000-8000-000000000000/two-paths', {});
    expect(res.status).toBe(404);
  });

  it('a mind map or an invest map gets 400 TWO_PATHS_UNSUPPORTED', async () => {
    stubModel();
    const mind = await createMap('mind', '思维导图');
    const mindRes = await t.call('POST', `/api/maps/${mind}/two-paths`, {});
    expect(mindRes.status).toBe(400);
    expect(errorCode(mindRes.body)).toBe('TWO_PATHS_UNSUPPORTED');

    const [invest] = await rows<{ id: string }>(t.db, "INSERT INTO maps(kind,title,description,meta) VALUES ('invest','投资组合','', '{}'::jsonb) RETURNING id");
    const investRes = await t.call('POST', `/api/maps/${invest!.id}/two-paths`, {});
    expect(investRes.status).toBe(400);
    expect(errorCode(investRes.body)).toBe('TWO_PATHS_UNSUPPORTED');
  });

  it('two unfair replies get 502 TWO_PATHS_UNFAIR and meta.twoPaths is not written', async () => {
    const bad = () => { const f = FAIR(); f.conventional.pros = []; return wrap(f); };
    stubModel(bad);
    const id = await createDecideMap('不公平的对比');
    const res = await t.call('POST', `/api/maps/${id}/two-paths`, {});
    expect(res.status).toBe(502);
    expect(errorCode(res.body)).toBe('TWO_PATHS_UNFAIR');
    const loaded = await t.call('GET', `/api/maps/${id}`);
    expect(loaded.body.map.meta.twoPaths).toBeUndefined();
  });

  it('storing the comparison does not change the map updated_at', async () => {
    stubModel();
    const id = await createDecideMap('更新时间');
    const before = (await rows<{ updated_at: Date }>(t.db, 'SELECT updated_at FROM maps WHERE id=$1', [id]))[0]!.updated_at;
    const res = await t.call('POST', `/api/maps/${id}/two-paths`, {});
    expect(res.status).toBe(200);
    const after = (await rows<{ updated_at: Date }>(t.db, 'SELECT updated_at FROM maps WHERE id=$1', [id]))[0]!.updated_at;
    expect(new Date(after).getTime()).toBe(new Date(before).getTime());
  });
});

describe('chat 「/两条路」', () => {
  it('a command with a decision gets a reply with twoPaths, both choices, and no proposals', async () => {
    stubModel();
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: `/两条路 ${QUESTION}`, execution: 'review' });
    expect(res.status).toBe(200);
    expect(res.body.assistant.twoPaths).toBeDefined();
    expect(res.body.assistant.content).toContain('进大厂做后端开发');
    expect(res.body.assistant.content).toContain('去创业公司做产品开发');
    expect(res.body.assistant.proposals).toEqual([]);
  });

  it('a bare 「/两条路」 uses the earlier user question, which the comparison prompt contains', async () => {
    const spy = stubModel();
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: `我在想${QUESTION}`, execution: 'review' });
    spy.mockClear();
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '/两条路', execution: 'review' });
    expect(res.status).toBe(200);
    expect(res.body.assistant.twoPaths).toBeDefined();
    const comparison = spy.mock.calls.find((c) => 'conventional' in ((c[0] as any).schema?.properties ?? {})) as any;
    expect(comparison).toBeDefined();
    expect(comparison[0].prompt).toContain(`我在想${QUESTION}`);
  });

  it('a bare 「/两条路」 with no earlier question asks for the decision and makes no model call', async () => {
    const spy = stubModel();
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '/两条路', execution: 'review' });
    expect(res.status).toBe(200);
    expect(res.body.assistant.content).toContain('请在命令后面写上要做的决定');
    expect(res.body.assistant.twoPaths).toBeUndefined();
    expect(spy).not.toHaveBeenCalled();
  });

  it('GET of the conversation returns the stored twoPaths on the assistant message', async () => {
    stubModel();
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: `/两条路 ${QUESTION}`, execution: 'review' });
    const loaded = (await t.call('GET', `/api/chat/conversations/${conv.id}`)).body;
    const saved = loaded.messages.find((m: any) => m.id === res.body.assistant.id);
    expect(saved.twoPaths).toEqual(res.body.assistant.twoPaths);
    expect(saved.twoPaths.conventional.choice).toBe('进大厂做后端开发');
  });
});

describe('compareTwoPaths: a failed model call gets the second attempt (found in the live evaluation, 2026-11-16)', () => {
  const fair = {
    conventional: { choice: '留在国企', why: '稳定，家人支持', outcome: '收入缓慢增长', horizon: '3-5 年', pros: ['稳定'], cons: ['增长慢'], evidence: [] },
    sunxue: { choice: '核实条款后去外企', why: '下行有限', outcome: '收入更高但波动大', horizon: '1-2 年', pros: ['收入高'], cons: ['不稳定'], evidence: [], principles: ['现实主义'] },
    same: false, difference: '稳定值多少钱', conventionalWins: '有房贷且家里只有一份收入时', firstStep: '向 HR 要书面条款',
  };
  it('retries once after a provider error and returns the second result', async () => {
    const { compareTwoPaths } = await import('../../apps/server/src/thinking/two-paths.js');
    let calls = 0;
    const ai = { generate: async () => { calls++; if (calls === 1) throw Object.assign(new Error('claude 退出码 1'), { code: 'CLAUDE_CLI_FAILED' }); return { json: fair, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } }; } } as any;
    const result = await compareTwoPaths(ai, { question: '要不要跳槽去外企', feature: 'chat' });
    expect(calls).toBe(2);
    expect(result.sunxue.choice).toBe('核实条款后去外企');
  });
  it('throws the provider error when both attempts fail, after exactly two calls', async () => {
    const { compareTwoPaths } = await import('../../apps/server/src/thinking/two-paths.js');
    let calls = 0;
    const ai = { generate: async () => { calls++; throw Object.assign(new Error('claude 退出码 1'), { code: 'CLAUDE_CLI_FAILED' }); } } as any;
    await expect(compareTwoPaths(ai, { question: '要不要跳槽去外企', feature: 'chat' })).rejects.toMatchObject({ code: 'CLAUDE_CLI_FAILED' });
    expect(calls).toBe(2);
  });
  it('does not retry when the user stopped the reply', async () => {
    const { compareTwoPaths } = await import('../../apps/server/src/thinking/two-paths.js');
    let calls = 0;
    const controller = new AbortController(); controller.abort();
    const ai = { generate: async () => { calls++; throw new Error('aborted'); } } as any;
    await expect(compareTwoPaths(ai, { question: '要不要跳槽去外企', feature: 'chat', signal: controller.signal })).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Part A2: the deepened fields (laws, applied, secondOrder, test) and their markdown
// ---------------------------------------------------------------------------------------------------------------------
describe('settleTwoPaths: laws on the conventional side', () => {
  it('keeps a valid law id with its reason and its Chinese name', () => {
    const raw = FAIR();
    raw.conventional.laws = [{ law: 'crowd', why: '报录比很高，没有可见的差异点' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.conventional.laws).toEqual([{ law: 'crowd', name: '不盲目参加同质化竞争', why: '报录比很高，没有可见的差异点' }]);
  });

  it('drops an unknown law id', () => {
    const raw = FAIR();
    raw.conventional.laws = [{ law: 'luck', why: '运气不好' }, { law: 'sunk', why: '已经读了两年' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.conventional.laws.map((l) => l.law)).toEqual(['sunk']);
  });

  it('drops a law with a missing or blank reason', () => {
    const raw = FAIR();
    raw.conventional.laws = [{ law: 'trend' }, { law: 'value', why: '   ' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.conventional.laws).toEqual([]);
  });

  it('keeps a repeated law once, with the first reason', () => {
    const raw = FAIR();
    raw.conventional.laws = [{ law: 'consensus', why: '大家都这样' }, { law: 'consensus', why: '父母希望如此' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.conventional.laws).toEqual([{ law: 'consensus', name: '不把共识当唯一答案', why: '大家都这样' }]);
  });

  it('caps the laws at three', () => {
    const raw = FAIR();
    raw.conventional.laws = [{ law: 'trend', why: 'a' }, { law: 'value', why: 'b' }, { law: 'crowd', why: 'c' }, { law: 'sunk', why: 'd' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.conventional.laws.map((l) => l.law)).toEqual(['trend', 'value', 'crowd']);
  });

  it('accepts an empty law list, and the comparison is still ok', () => {
    const raw = FAIR();
    raw.conventional.laws = [];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.conventional.laws).toEqual([]);
  });
});

describe('settleTwoPaths: applied principles on the 孙学 side', () => {
  it('keeps a valid principle with its judgment, and principles equals the applied names in order', () => {
    const raw = FAIR();
    raw.sunxue.applied = [
      { principle: '长期复利主义', judgment: '这一年积累的是可以带走的项目经历' },
      { principle: '非对称竞争', judgment: '最坏是半年积蓄用完，上行是直接拿到一线产品经验' },
    ];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.sunxue.applied).toEqual(raw.sunxue.applied);
    expect(r.value.sunxue.principles).toEqual(['长期复利主义', '非对称竞争']);
  });

  it('drops an unknown principle name', () => {
    const raw = FAIR();
    raw.sunxue.applied = [{ principle: '运气', judgment: '看运气' }, { principle: '现实主义', judgment: '先核实他们的真实营收' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.sunxue.applied).toEqual([{ principle: '现实主义', judgment: '先核实他们的真实营收' }]);
  });

  it('drops an entry with a blank judgment', () => {
    const raw = FAIR();
    raw.sunxue.applied = [{ principle: '现实主义', judgment: '   ' }, { principle: '自我革命', judgment: '半年后若营收没增长就改判' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.sunxue.applied.map((a) => a.principle)).toEqual(['自我革命']);
  });

  it('keeps a repeated principle once, with the first judgment', () => {
    const raw = FAIR();
    raw.sunxue.applied = [{ principle: '现实主义', judgment: '第一条' }, { principle: '现实主义', judgment: '第二条' }];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.sunxue.applied).toEqual([{ principle: '现实主义', judgment: '第一条' }]);
  });

  it('caps the applied principles at three', () => {
    const raw = FAIR();
    raw.sunxue.applied = ['现实主义', '第一性原理', '动态发展观', '结构性思维'].map((p) => ({ principle: p, judgment: `${p}的判断` }));
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.sunxue.applied.map((a) => a.principle)).toEqual(['现实主义', '第一性原理', '动态发展观']);
  });

  it('when applied is empty but principles has valid names, the comparison is accepted with those names and applied []', () => {
    const raw = FAIR();
    raw.sunxue.applied = [];
    raw.sunxue.principles = ['非对称竞争', '运气', '长期复利主义'];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.sunxue.principles).toEqual(['非对称竞争', '长期复利主义']);
    expect(r.value.sunxue.applied).toEqual([]);
  });

  it('when both applied and principles are empty or invalid, the comparison is rejected with a message about 原则', () => {
    const raw = FAIR();
    raw.sunxue.applied = [{ principle: '运气', judgment: '看运气' }];
    raw.sunxue.principles = ['运气'];
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problem).toContain('原则');
  });
});

describe('settleTwoPaths: secondOrder and test', () => {
  it('trims secondOrder on each side', () => {
    const raw = FAIR();
    raw.conventional.secondOrder = '  大厂的晋升会让你更难换赛道  ';
    raw.sunxue.secondOrder = '  积累的作品会成为下一份工作的入场券  ';
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.conventional.secondOrder).toBe('大厂的晋升会让你更难换赛道');
    expect(r.ok && r.value.sunxue.secondOrder).toBe('积累的作品会成为下一份工作的入场券');
  });

  it('cuts secondOrder to 300 characters', () => {
    const raw = FAIR();
    raw.sunxue.secondOrder = '推'.repeat(400);
    const r = settleTwoPaths(raw, QUESTION, 0);
    expect(r.ok && r.value.sunxue.secondOrder.length).toBe(300);
  });

  it('a missing secondOrder is an empty string', () => {
    const r = settleTwoPaths(FAIR(), QUESTION, 0);
    expect(r.ok && r.value.conventional.secondOrder).toBe('');
    expect(r.ok && r.value.sunxue.secondOrder).toBe('');
  });

  it('keeps a test with all four parts', () => {
    const raw = FAIR();
    raw.test = { signal: '月收入与存款余额', by: '2027 年 6 月', ifConventional: '存款低于 5 万', ifSunxue: '半年内拿到第二个付费项目' };
    const r = settleTwoPaths(raw, QUESTION, 0);
    // `days` was added 2026-11-16 so the check can come due in 判断簿; it is null when the model gives none.
    expect(r.ok && r.value.test).toEqual({ ...raw.test, days: null });
  });

  it('keeps days only as an integer from 7 to 1095', () => {
    const base = { signal: '月收入与存款余额', by: '6 个月后', ifConventional: '存款低于 5 万', ifSunxue: '半年内拿到第二个付费项目' };
    const daysOf = (days: unknown) => { const raw = FAIR(); raw.test = { ...base, days }; const r = settleTwoPaths(raw, QUESTION, 0); return r.ok ? r.value.test?.days : 'rejected'; };
    expect(daysOf(180)).toBe(180);
    expect(daysOf(7)).toBe(7);
    expect(daysOf(1095)).toBe(1095);
    for (const bad of [6, 0, -30, 1096, 90.5, '180', null, undefined]) expect(daysOf(bad)).toBeNull();
  });

  it('a test with any part missing or blank becomes null, and the comparison is still accepted', () => {
    const parts = ['signal', 'by', 'ifConventional', 'ifSunxue'] as const;
    for (const part of parts) {
      const raw = FAIR();
      raw.test = { signal: '月收入', by: '6 个月后', ifConventional: '收入不增长', ifSunxue: '收入翻倍' };
      delete raw.test[part];
      const r = settleTwoPaths(raw, QUESTION, 0);
      expect(r.ok, `missing ${part}`).toBe(true);
      if (r.ok) expect(r.value.test, `missing ${part}`).toBeNull();
    }
    const blank = FAIR();
    blank.test = { signal: '月收入', by: '6 个月后', ifConventional: '   ', ifSunxue: '收入翻倍' };
    const r = settleTwoPaths(blank, QUESTION, 0);
    expect(r.ok && r.value.test).toBeNull();
  });

  it('no test at all is null', () => {
    const r = settleTwoPaths(FAIR(), QUESTION, 0);
    expect(r.ok && r.value.test).toBeNull();
  });
});

describe('twoPathsMarkdown: the deepened sections', () => {
  const full = (): TwoPaths => {
    const raw = FAIR();
    raw.conventional.laws = [{ law: 'crowd', why: '报录比很高' }];
    raw.conventional.secondOrder = '晋升之后换赛道的成本更高';
    raw.sunxue.applied = [{ principle: '非对称竞争', judgment: '最坏是半年积蓄用完' }];
    raw.sunxue.secondOrder = '作品会成为下一份工作的入场券';
    raw.test = { signal: '月收入与存款余额', by: '2027 年 6 月', ifConventional: '存款低于 5 万', ifSunxue: '拿到第二个付费项目' };
    const r = settleTwoPaths(raw, QUESTION, 0);
    if (!r.ok) throw new Error(r.problem);
    return r.value;
  };

  it('includes 再往后一步, 会踩到的底线 with the rule name, 原则怎么用在这件事上 and 怎么知道哪条路对 when present', () => {
    const md = twoPathsMarkdown(full());
    expect(md).toContain('再往后一步');
    expect(md).toContain('会踩到的底线');
    expect(md).toContain('不盲目参加同质化竞争');
    expect(md).toContain('原则怎么用在这件事上');
    expect(md).toContain('非对称竞争：最坏是半年积蓄用完');
    expect(md).toContain('怎么知道哪条路对');
    expect(md).toContain('月收入与存款余额');
    expect(md).not.toContain('undefined');
  });

  it('has none of those headings when the fields are absent, and never prints undefined', () => {
    const md = twoPathsMarkdown(settleTwoPaths(FAIR(), QUESTION, 0).ok ? (settleTwoPaths(FAIR(), QUESTION, 0) as any).value : null);
    expect(md).not.toContain('再往后一步');
    expect(md).not.toContain('会踩到的底线');
    expect(md).not.toContain('原则怎么用在这件事上');
    expect(md).not.toContain('怎么知道哪条路对');
    expect(md).not.toContain('undefined');
  });

  it('a stored comparison without the new fields (no laws, applied or test) still prints without undefined', () => {
    const old = full() as any;
    delete old.conventional.laws;
    delete old.sunxue.applied;
    old.test = null;
    const md = twoPathsMarkdown(old);
    expect(md).toContain('传统路径');
    expect(md).not.toContain('undefined');
    expect(md).not.toContain('怎么知道哪条路对');
  });
});
