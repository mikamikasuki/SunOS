import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NO_ANALYSIS, settleRoute, skipRouting } from '../../apps/server/src/thinking/route-analysis.js';
import { principleNames } from '../../apps/server/src/thinking/two-paths.js';
import { firstPrinciplesMarkdown } from '../../apps/server/src/thinking/first-principles.js';
import { setupTestApp, type TestApp } from './helpers.js';

// Which deeper analysis a chat message calls for: the pure rules (skipRouting, settleRoute) and the chat route with a
// stubbed model. Each model call is classified by its schema, so a stub can answer the chat turn, the comparison,
// the structure agent and the six-law audit differently. No real model calls; the database is an isolated throwaway.

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_route' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** The call a schema belongs to: two_paths (comparison), map / shifts (structure agent), reply (chat turn), laws, route. */
function kindOf(req: any): string {
  const p = req.schema?.properties ?? {};
  if (p.conventional) return 'two_paths';
  if (p.elements) return 'map';
  if (p.shifts) return 'shifts';
  if (p.reply) return 'reply';
  if (req.schema?.required?.includes('checks')) return 'laws';
  if (req.schema?.required?.includes('situationKnown')) return 'route';
  if ('fundamentals' in p) return 'decompose';
  if ('rebuild' in p) return 'rebuild';
  if ('downgrade' in p) return 'review';
  return 'other';
}

// First-principles stage outputs (the same shapes as tests/server/first-principles.test.ts).
const FP_DECOMPOSE = {
  goal: { win: '判断学历与找工作的关系', horizon: '一年', constraints: [] },
  fundamentals: [
    { id: 'F1', truth: '招聘方看到的是可以核实的能力与经历', kind: '人与行为', whyBedrock: '招聘决策的依据', evidence: '常识', confidence: '较确定' },
    { id: 'F2', truth: '学历是筛选信号之一，不是能力本身', kind: '经济与供需', whyBedrock: '信号与能力的区别', evidence: '推理', confidence: '较确定' },
  ],
  quantities: [],
  assumptions: [{ belief: '学历越高越好找工作', origin: '惯例', verdict: '取决于行业', reason: 'F1、F2', condition: '岗位是否看重学历' }],
};
const FP_REBUILD = {
  rebuild: [{ step: '招聘看重可核实的能力', uses: ['F1'], reasoning: '能力决定产出' }],
  conclusion: '学历在部分岗位是筛选信号，不等于更好找工作',
  nonConsensus: [{ option: '先做可展示的作品', why: 'F1 说明可核实的经历更有用', risk: '需要时间' }],
  leverage: [{ lever: '作品集', effect: '直接替代学历的筛选信号' }],
  firstStep: '找十个目标岗位，统计要求学历的比例',
};
const FP_REVIEW = {
  issues: [],
  downgrade: [],
  unknowns: [{ question: '目标行业对学历的要求', howToFind: '看十个岗位描述', wouldChange: '多数要求学历则结论改变' }],
  confidence: '中',
  confidenceWhy: '行业差异尚未核实',
  verdict: '学历是信号之一，是否越高越好取决于行业和岗位',
};

const fairPaths = () => ({
  conventional: {
    choice: '进大厂做后端开发', why: '工作稳定，身边的人都这么选', outcome: '三年后成为中级工程师，薪资稳步上涨',
    horizon: '3 年', pros: ['收入稳定', '有成熟的培养体系'], cons: ['成长速度可能较慢'], evidence: [],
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

/** A comparison the rules reject: the conventional side has no pros. */
const unfairPaths = () => { const p: any = fairPaths(); p.conventional.pros = []; return p; };

const structureMap = { elements: [
  { kind: '参与者', name: '平台', detail: '按流量分成，激励是扩大内容供给', evidence: '推断', inferred: true },
  { kind: '规则', name: '内容审核', detail: '限制过度推送，鼓励原创', evidence: '某政策文件', inferred: false },
  { kind: '成本曲线', name: 'AI 生成成本', detail: '在快速下降', evidence: '行业报告', inferred: false },
] };
const structureShifts = { shifts: [{ change: '内容生产成本下降，供给变多', winners: '平台', losers: '中小内容团队', horizon: '1-2 年', uses: ['C1', 'A1'] }], forYou: '如果你做内容生产，要避开同质化的赛道', move: '本周整理一份自己的差异化清单' };

const savingsAsk = {
  why: '结论取决于你能撑多久',
  questions: [
    { id: 'savings', label: '存款能撑多久？', kind: 'choice', options: ['3 个月', '6 个月', '12 个月以上'] },
  ],
};

const TOPIC = '毕业后进大厂还是去创业公司，两份 offer 都在手上';
const QUESTION = '毕业后进大厂还是去创业公司，两份 offer 都在手上，我该怎么选？';

/**
 * Sends one message with the model stubbed. `chat` is the chat turn's output; `paths` the comparison's raw output
 * (a function is called per attempt); `structure` makes the map and shift calls succeed. Returns the assistant
 * message, the status, and the kinds of every model call in order.
 */
async function send(content: string, script: { chat: unknown; paths?: () => unknown; structure?: boolean }) {
  const calls: string[] = [];
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    const kind = kindOf(req);
    calls.push(kind);
    switch (kind) {
      case 'reply': return answer(script.chat) as any;
      case 'two_paths': return answer(script.paths ? script.paths() : fairPaths()) as any;
      case 'map': return answer(script.structure ? structureMap : { elements: [] }) as any;
      case 'shifts': return answer(script.structure ? structureShifts : { shifts: [], forYou: '', move: '' }) as any;
      case 'laws': return answer({ checks: [] }) as any;
      case 'route': return answer({ kind: 'none', situationKnown: false }) as any;
      case 'decompose': return answer(structuredClone(FP_DECOMPOSE)) as any;
      case 'rebuild': return answer(structuredClone(FP_REBUILD)) as any;
      case 'review': return answer(structuredClone(FP_REVIEW)) as any;
      default: return answer({}) as any;
    }
  });
  try {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content });
    return { conv: conv.id as string, status: res.status, message: res.body.assistant as any, calls };
  } finally {
    spy.mockRestore();
  }
}

const REPLY = '我的看法是先去创业公司试一年，但要看你的存款。';
const reply = (analysis?: unknown, extra: Record<string, unknown> = {}) => ({ reply: REPLY, proposals: [], lookups: [], ...(analysis === undefined ? {} : { analysis }), ...extra });

// ---------------------------------------------------------------------------------------------------------------------
// Part A: pure rules
// ---------------------------------------------------------------------------------------------------------------------
describe('skipRouting', () => {
  it('skips empty and blank messages', () => {
    expect(skipRouting('')).toBe(true);
    expect(skipRouting('   ')).toBe(true);
  });

  it('skips messages shorter than eight characters', () => {
    expect(skipRouting('abcdefg')).toBe(true);
    expect([...'辞职考公还是留'].length).toBe(7);
    expect(skipRouting('辞职考公还是留')).toBe(true);
  });

  it('skips slash commands, including the fullwidth slash', () => {
    expect(skipRouting('/记账 35')).toBe(true);
    expect(skipRouting('／两条路 x')).toBe(true);
  });

  // Spec change 2026-11-16: an answer to a clarifying question is when the situation has just become complete, so it
  // is routed like any other message. Skipping it left decisions that began with a question without their analysis.
  it('routes answers to a clarifying question (【补充信息】…) like any other message', () => {
    expect(skipRouting('【补充信息】我 28 岁，存款 20 万')).toBe(false);
    expect(skipRouting('先按常见情况回答：辞职考公还是留在公司？')).toBe(false);
  });

  it('does not skip a normal 20-character question', () => {
    const question = '我现在的工作收入稳定但成长很慢，该怎么办';
    expect([...question].length).toBe(20);
    expect(skipRouting(question)).toBe(false);
  });
});

describe('settleRoute', () => {
  it('keeps a valid two_paths route with a topic', () => {
    const r = settleRoute({ kind: 'two_paths', topic: '辞职考公还是留在现在的公司', reason: '两条路都有具体代价' });
    expect(r).toEqual({ kind: 'two_paths', topic: '辞职考公还是留在现在的公司', reason: '两条路都有具体代价' });
  });

  it('turns kind none into NO_ANALYSIS, even with a topic', () => {
    expect(settleRoute({ kind: 'none', topic: '辞职考公还是留在现在的公司', reason: 'x' })).toEqual(NO_ANALYSIS);
  });

  it('turns an unknown kind into none', () => {
    expect(settleRoute({ kind: 'swot', topic: '辞职考公还是留在现在的公司', reason: 'x' })).toEqual(NO_ANALYSIS);
  });

  it('turns a topic shorter than six characters, or a missing topic, into none', () => {
    expect(settleRoute({ kind: 'two_paths', topic: '考公吗', reason: 'x' })).toEqual(NO_ANALYSIS);
    expect(settleRoute({ kind: 'two_paths', topic: '辞职考公', reason: 'x' })).toEqual(NO_ANALYSIS);
    expect(settleRoute({ kind: 'two_paths', reason: 'x' })).toEqual(NO_ANALYSIS);
    expect(settleRoute({ kind: 'structure', topic: '     ', reason: 'x' })).toEqual(NO_ANALYSIS);
  });

  it('turns a non-object, null or string value into none', () => {
    expect(settleRoute(null)).toEqual(NO_ANALYSIS);
    expect(settleRoute(undefined)).toEqual(NO_ANALYSIS);
    expect(settleRoute(42)).toEqual(NO_ANALYSIS);
    expect(settleRoute('two_paths')).toEqual(NO_ANALYSIS);
  });

  it('cuts the topic to 600 characters and the reason to 200', () => {
    const r = settleRoute({ kind: 'structure', topic: '结'.repeat(700), reason: '理'.repeat(300) });
    expect(r.kind).toBe('structure');
    expect(r.topic.length).toBe(600);
    expect(r.reason.length).toBe(200);
  });

  it('knows the first_principles kind', () => {
    expect(settleRoute({ kind: 'first_principles', topic: '学历越高越好找工作这个说法站得住吗', reason: '一个普遍的说法' }).kind).toBe('first_principles');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Part B: the chat route with a stubbed model
// ---------------------------------------------------------------------------------------------------------------------
describe('chat route analysis', () => {
  it('1: two_paths with a fair comparison attaches twoPaths and keeps the chat reply text', async () => {
    const { status, message } = await send(QUESTION, { chat: reply({ kind: 'two_paths', topic: TOPIC, reason: '两条路都有具体代价' }) });
    expect(status).toBe(200);
    expect(message.content).toBe(REPLY);
    expect(message.twoPaths).toBeDefined();
    expect(message.twoPaths.conventional.choice).toBe('进大厂做后端开发');
    expect(message.twoPaths.sunxue.choice).toBe('去创业公司做产品开发');
    expect(message.structure).toBeUndefined();
    expect(message.suggest).toBeUndefined();
  });

  it('2: structure attaches markdown containing 结构性变化 and no twoPaths', async () => {
    const { status, message, calls } = await send('AI 编程工具对初级程序员岗位的影响是什么？', {
      chat: reply({ kind: 'structure', topic: 'AI 编程工具对初级程序员岗位的影响，会改变谁的议价能力', reason: '行业变化' }), structure: true,
    });
    expect(status).toBe(200);
    expect(message.structure).toContain('结构性变化');
    expect(message.twoPaths).toBeUndefined();
    expect(calls).toContain('map');
    expect(calls).toContain('shifts');
    expect(calls).not.toContain('two_paths');
  });

  it('3: first_principles returns a suggest card and runs neither the comparison nor the structure agent', async () => {
    const topic = '学历越高越好找工作，这个说法在什么前提下成立';
    const { status, message, calls } = await send('大家都说学历越高越好找工作，这到底成不成立？', {
      chat: reply({ kind: 'first_principles', topic, reason: '一个被普遍接受的说法' }),
    });
    expect(status).toBe(200);
    expect(message.suggest).toEqual({ kind: 'first_principles', topic, reason: '一个被普遍接受的说法' });
    expect(calls.filter((k) => k === 'two_paths')).toHaveLength(0);
    expect(calls.filter((k) => k === 'map' || k === 'shifts')).toHaveLength(0);
    expect(message.twoPaths).toBeUndefined();
    expect(message.structure).toBeUndefined();
  });

  it('4: none, missing or malformed analysis attaches nothing and makes the same model calls as a plain reply', async () => {
    const message4 = '我在一家互联网公司做后端，工作三年了，最近想聊聊职业规划';
    const plain = await send(message4, { chat: { reply: REPLY, proposals: [], lookups: [] } });
    const variants: unknown[] = [reply({ kind: 'none', topic: '', reason: '' }), reply(undefined), reply({ kind: 'swot', topic: '', reason: '' })];
    for (const analysis of variants) {
      const r = await send(message4, { chat: analysis === undefined ? reply() : analysis });
      expect(r.status).toBe(200);
      expect(r.message.twoPaths).toBeUndefined();
      expect(r.message.structure).toBeUndefined();
      expect(r.message.suggest).toBeUndefined();
      expect(r.calls).toEqual(plain.calls);
    }
  });

  it('4b: an analysis of kind swot with an empty topic does not run anything', async () => {
    const r = await send(QUESTION, { chat: reply({ kind: 'swot', topic: '', reason: '' }) });
    expect(r.message.twoPaths).toBeUndefined();
    expect(r.calls.filter((k) => k === 'two_paths')).toHaveLength(0);
  });

  it('5: two_paths together with an ask (a clarifying question) drops the comparison', async () => {
    const { status, message, calls } = await send(QUESTION, {
      chat: reply({ kind: 'two_paths', topic: TOPIC, reason: '两条路都有具体代价' }, { ask: savingsAsk, reply: '先问一件事，再给判断。' }),
    });
    expect(status).toBe(200);
    expect(message.ask).toBeDefined();
    expect(message.twoPaths).toBeUndefined();
    expect(calls).toContain('two_paths');
  });

  it('6: a comparison that is rejected twice still delivers the reply, with no twoPaths and no error on the message', async () => {
    const { status, message } = await send(QUESTION, {
      chat: reply({ kind: 'two_paths', topic: TOPIC, reason: '两条路都有具体代价' }), paths: unfairPaths,
    });
    expect(status).toBe(200);
    expect(message.content).toBe(REPLY);
    expect(message.twoPaths).toBeUndefined();
    expect(message.error).toBeUndefined();
  });

  it('7: a message skipRouting rejects gets no analysis and no comparison call, even when the output asks for one', async () => {
    const { status, message, calls } = await send('好的，谢谢', {
      chat: reply({ kind: 'two_paths', topic: TOPIC, reason: '两条路都有具体代价' }),
    });
    expect(status).toBe(200);
    expect(message.twoPaths).toBeUndefined();
    expect(calls.filter((k) => k === 'two_paths')).toHaveLength(0);
  });

  it('8: GET of the conversation returns the stored twoPaths, structure and suggest', async () => {
    const paths = await send(QUESTION, { chat: reply({ kind: 'two_paths', topic: TOPIC, reason: 'x' }) });
    const loadedPaths = (await t.call('GET', `/api/chat/conversations/${paths.conv}`)).body;
    const savedPaths = loadedPaths.messages.find((m: any) => m.id === paths.message.id);
    expect(savedPaths.twoPaths.sunxue.choice).toBe('去创业公司做产品开发');

    const structure = await send('出生人口下降对教培行业意味着什么？', {
      chat: reply({ kind: 'structure', topic: '出生人口下降对教培行业意味着什么，影响谁', reason: 'x' }), structure: true,
    });
    const loadedStructure = (await t.call('GET', `/api/chat/conversations/${structure.conv}`)).body;
    expect(loadedStructure.messages.find((m: any) => m.id === structure.message.id).structure).toContain('结构性变化');

    const suggest = await send('努力就一定有回报，这句话的前提是什么？', {
      chat: reply({ kind: 'first_principles', topic: '努力一定有回报这句话的前提是什么', reason: '常见信念' }),
    });
    const loadedSuggest = (await t.call('GET', `/api/chat/conversations/${suggest.conv}`)).body;
    expect(loadedSuggest.messages.find((m: any) => m.id === suggest.message.id).suggest).toEqual({ kind: 'first_principles', topic: '努力一定有回报这句话的前提是什么', reason: '常见信念' });
  });

  it('the principle list the comparison uses is the eight-item list (guards the stub above)', () => {
    expect(principleNames).toHaveLength(8);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Part C: the `requested` flag (the person asked for the analysis in words) and the chat route
// ---------------------------------------------------------------------------------------------------------------------
describe('settleRoute: requested', () => {
  const base = { kind: 'first_principles', topic: '学历越高越好找工作这个说法站得住吗', reason: '一个普遍的说法' };
  it('keeps requested only when it is literally true', () => {
    expect(settleRoute({ ...base, requested: true }).requested).toBe(true);
  });
  it('drops requested when it is the string true, the number 1, false or missing', () => {
    for (const value of ['true', 1, false, undefined, 'yes']) {
      const r = settleRoute({ ...base, requested: value });
      expect(r.requested, `requested ${String(value)}`).toBeUndefined();
      expect(r).not.toHaveProperty('requested');
    }
  });
});

describe('chat route: requested first_principles', () => {
  it('requested true runs the first-principles agent; the analysis is the answer, with no suggest and no proposals', async () => {
    const topic = '学历越高越好找工作这个说法站得住吗';
    const { status, message, calls } = await send('用第一性原理帮我推一遍：为什么大家都说学历越高越好找工作', {
      chat: reply({ kind: 'first_principles', topic, reason: '一个普遍的说法', requested: true }),
    });
    expect(status).toBe(200);
    expect(calls).toContain('decompose');
    expect(calls).toContain('rebuild');
    expect(calls).toContain('review');
    expect(message.firstPrinciples).toBeDefined();
    expect(message.content).toBe(firstPrinciplesMarkdown(message.firstPrinciples));
    expect(message.content).toContain(FP_REVIEW.verdict);
    expect(message.suggest).toBeUndefined();
    expect(message.proposals).toEqual([]);
    expect(message.routed).toEqual({ kind: 'first_principles', attached: true });
  });

  it('first_principles without requested gives suggest and makes no first-principles calls', async () => {
    const topic = '学历越高越好找工作，这个说法在什么前提下成立';
    const { status, message, calls } = await send('大家都说学历越高越好找工作，这到底成不成立？', {
      chat: reply({ kind: 'first_principles', topic, reason: '一个被普遍接受的说法' }),
    });
    expect(status).toBe(200);
    expect(message.suggest).toEqual({ kind: 'first_principles', topic, reason: '一个被普遍接受的说法' });
    expect(calls).not.toContain('decompose');
    expect(calls).not.toContain('rebuild');
    expect(calls).not.toContain('review');
    expect(message.firstPrinciples).toBeUndefined();
  });

  it('requested true with kind two_paths still attaches twoPaths as before', async () => {
    const { status, message, calls } = await send(QUESTION, {
      chat: reply({ kind: 'two_paths', topic: TOPIC, reason: '两条路都有具体代价', requested: true }),
    });
    expect(status).toBe(200);
    expect(message.twoPaths).toBeDefined();
    expect(message.twoPaths.sunxue.choice).toBe('去创业公司做产品开发');
    expect(message.firstPrinciples).toBeUndefined();
    expect(calls).toContain('two_paths');
  });
});

