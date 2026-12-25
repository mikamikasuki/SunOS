import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';
import { AiError } from '../../apps/server/src/ai/types.js';
import { branchCount, looksLikeDecision, unsourcedStatistics } from '../../apps/server/src/thinking/decision.js';
import { refersToUnseenAnswer } from '../../apps/server/src/chat/agent.js';
import { publicQuery } from '../../apps/server/src/research/reality.js';
import { feasibilityWithoutOutcome, gradeSource } from '../../apps/server/src/research/source-tiers.js';

// Decision questions get routing, a hidden analysis, a reality check for market questions and one checked rewrite.
// The model is stubbed by the schema each step asks for.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
// 'verify' is the claim-by-claim check, 'calc' the decision-calculation input call and 'laws' the 六律 review (all added 2026-11-14).
const kindOf = (req: any) => req.schema?.properties?.points?.items?.properties?.basis ? 'opposing' : req.schema?.properties?.claims?.items?.properties?.verdict ? 'verify' : req.schema?.required?.includes('applicable') ? 'calc' : req.schema?.required?.includes('checks') ? 'laws' : req.schema?.required?.includes('situationKnown') ? 'route' : req.schema?.required?.includes('evidence') ? 'pulse' : req.schema?.required?.[0] === 'notes' ? 'analysis' : 'reply';

async function ask(content: string, handle: (kind: string, req: any, n: number) => unknown) {
  const seen: any[] = []; const count: Record<string, number> = {};
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    const kind = kindOf(req); count[kind] = (count[kind] ?? 0) + 1; seen.push({ kind, req });
    const out = handle(kind, req, count[kind]);
    if (out instanceof Error) throw out;
    return answer(out) as any;
  });
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content })).body;
  spy.mockRestore();
  return { seen, sent };
}

const evidence = [{ claim: '入门岗位', reality: '面向 0-2 年经验的数据岗位只占 3.2%', source: '某招聘平台研究报告', date: '2026-05', dataType: '大样本数据', stake: true }];

describe('decision questions in chat', () => {
  it('leaves ordinary messages alone', async () => {
    const { seen } = await ask('帮我写一封请假邮件。', () => ({ reply: '好的', proposals: [], lookups: [] }));
    expect(seen.map((s) => s.kind)).toEqual(['reply']);
  });

  it('checks a market question against recent evidence and rewrites once when a statistic has no source', async () => {
    const { seen, sent } = await ask('统计硕士应届生做数据科学家前景怎么样？', (kind, _req, n) => {
      if (kind === 'route') return { kind: 'market', situationKnown: false };
      if (kind === 'calc') return { applicable: false, unit: '万元', tolerance: null, options: [] };
      if (kind === 'laws') return { checks: [] };
      if (kind === 'verify') return { claims: [] };
      if (kind === 'opposing') return { points: [] };
      if (kind === 'pulse') return { decisive: ['面向 0-2 年经验的岗位占比'], evidence };
      if (kind === 'analysis') return { notes: '共识：前景好。决定性的是入门岗位。' };
      return n === 1
        ? { reply: '前景偏弱。入门岗位只占 3.2%，行业缺口 45 万人。', proposals: [], lookups: [] }
        : { reply: '直接以数据科学家入行偏难。如果你有实习：同时投分析岗。如果你没有实习：先做项目。入门岗位只占 3.2%（某招聘平台研究报告，2026-05）。', proposals: [], lookups: [] };
    });
    const pulse = seen.find((s) => s.kind === 'pulse').req;
    expect(pulse.web).toEqual({ maxTurns: 6 });
    const first = seen.find((s) => s.kind === 'reply').req;
    expect(first.system).toContain('面向 0-2 年经验的数据岗位只占 3.2%');
    expect(first.system).toContain('发布方有利益');
    expect(first.system).toContain('如果你');
    const second = seen.filter((s) => s.kind === 'reply')[1].req;
    expect(JSON.stringify(second.messages.at(-1))).toContain('45万');
    expect(sent.assistant.content).toContain('3.2%');
    expect(sent.assistant.content).not.toContain('45 万');
  });

  it('lists unverified figures under the reply instead of rewriting when they are the only problem', async () => {
    const { seen, sent } = await ask('我做了 5 年运营，月薪 1.4 万，数据科学家前景怎么样？', (kind) => {
      if (kind === 'route') return { kind: 'market', situationKnown: true };
      if (kind === 'calc') return { applicable: false, unit: '万元', tolerance: null, options: [] };
      if (kind === 'laws') return { checks: [] };
      if (kind === 'verify') return { claims: [] };
      if (kind === 'opposing') return { points: [] };
      if (kind === 'pulse') return { decisive: ['面向 0-2 年经验的岗位占比'], evidence };
      if (kind === 'analysis') return { notes: '分析' };
      return { reply: '前景偏弱。入门岗位只占 3.2%[1]，行业缺口 45 万人；你月薪 1.4 万，转岗起薪 8000 元×12＝9.6 万。', proposals: [], lookups: [] };
    });
    expect(seen.filter((s) => s.kind === 'reply')).toHaveLength(1);
    expect(sent.assistant.content).toContain('这些数字是估算');
    expect(sent.assistant.content).toMatch(/估算[^\n]*45万/);
    expect(sent.assistant.content).not.toMatch(/估算[^\n]*(1\.4万|9\.6万|3\.2%)/);
  });

  it('tells the model when it cannot search instead of answering market questions from memory', async () => {
    const { seen } = await ask('前端开发现在还值得入行吗？', (kind) => {
      if (kind === 'route') return { kind: 'market', situationKnown: true };
      if (kind === 'calc') return { applicable: false, unit: '万元', tolerance: null, options: [] };
      if (kind === 'laws') return { checks: [] };
      if (kind === 'verify') return { claims: [] };
      if (kind === 'opposing') return { points: [] };
      if (kind === 'pulse') return new AiError('WEB_UNSUPPORTED', '「本地模型」不能联网搜索。', 400);
      if (kind === 'analysis') return { notes: '分析' };
      return { reply: '这次没有做现实核查，结论是条件式的。', proposals: [], lookups: [] };
    });
    expect(seen.find((s) => s.kind === 'reply').req.system).toContain('当前模型不能联网，这次没有做现实核查');
  });

  it('asks for two branches when the situation is unknown, and does not search for personal questions', async () => {
    const { seen, sent } = await ask('要不要辞职读全日制 MBA？', (kind, _req, n) => {
      if (kind === 'route') return { kind: 'personal', situationKnown: false };
      if (kind === 'calc') return { applicable: false, unit: '万元', tolerance: null, options: [] };
      if (kind === 'laws') return { checks: [] };
      if (kind === 'verify') return { claims: [] };
      if (kind === 'opposing') return { points: [] };
      if (kind === 'analysis') return { notes: '分析' };
      return n === 1 ? { reply: '先别辞职，先探图再说。', proposals: [], lookups: [] } : { reply: '取决于存款和目标行业。如果你存款能撑两年：可以申请。如果你撑不到一年：先读在职。', proposals: [], lookups: [] };
    });
    expect(seen.some((s) => s.kind === 'pulse')).toBe(false);
    const fix = JSON.stringify(seen.filter((s) => s.kind === 'reply')[1].req.messages.at(-1));
    expect(fix).toContain('如果你');
    expect(fix).toContain('先探图');
    expect(sent.assistant.content).toContain('如果你存款能撑两年');
  });
});

describe('decision helpers', () => {
  it('pre-filters decision questions', () => {
    expect(['要不要转行做 AI？', '数据科学前景怎么样？', '现在开奶茶店还能赚钱吗？', '电动车还是油车划算？'].every(looksLikeDecision)).toBe(true);
    expect(['帮我写一封请假邮件。', '解释一下复利。', '今天在山姆花了 680'].some(looksLikeDecision)).toBe(false);
  });
  it('finds statistics that are not in the evidence but lets advice counts through', () => {
    expect(unsourcedStatistics('入门岗只占 3.2%，缺口 45 万人。先看 30 个岗位，至少投 50 个岗位。', evidence as any)).toEqual(['45万']);
  });
  it('accepts numbers the user stated, and still flags invented ones', () => {
    const said = '我 28 岁，月薪 1.4 万，存款 15 万，月租 8,000。';
    expect(unsourcedStatistics('你月薪 1.4万、存款 15 万，月租 8000 元，行业缺口 45 万人。', evidence as any, said)).toEqual(['45万']);
    expect(unsourcedStatistics('你月薪 1.4万、存款 15 万。', evidence as any)).toEqual(['1.4万', '15万']);
  });
  it('accepts arithmetic written with its formula, not bare figures or per-unit rates', () => {
    expect(unsourcedStatistics('房租一年 7000 元×12＝8.4 万，回本要 40 万 ÷ 1.7 万 ≈ 24 个月。', evidence as any)).toEqual([]);
    expect(unsourcedStatistics('奶茶店毛利率约 55%，每月净赚 6000元/月。', evidence as any)).toEqual(['55%', '6000元']);
  });
  it('keeps search queries free of health and relationship details', () => {
    expect(['数据科学 应届 求职 2026', '35岁 转行 产品经理', '国际学校 孩子 学费'].every(publicQuery)).toBe(true);
    expect(['F1 OPT 找工作 焦虑', '男朋友 收入高 一起买房'].some(publicQuery)).toBe(false);
  });
  it('catches replies that point to an answer the user never saw', () => {
    expect(refersToUnseenAnswer('我上一条回答已经给出了判断框架，这里把它完整重新写出来。')).toBe(true);
    expect(refersToUnseenAnswer('我上一条已经给出了判断和两个分支，这里把完整内容重新写一遍。')).toBe(true);
    expect(refersToUnseenAnswer('结论取决于两个条件：存款和经验。')).toBe(false);
    // Chat eval decide-full-career (2026-11-12): the first reply opened with 「我的判断没有变」.
    expect(refersToUnseenAnswer('我的判断没有变：现在不辞职、不报班转行，先用 3 个月做两件事。')).toBe(true);
    expect(refersToUnseenAnswer('结论仍然和之前一样：先别辞职。')).toBe(true);
    expect(refersToUnseenAnswer('如果数据显示你的判断没有变，再考虑下一步。')).toBe(false);
  });

  it('asks once for a complete reply when the first one points to an unseen answer', async () => {
    const { seen, sent } = await ask('帮我写一段自我介绍。', (_kind, _req, n) => n === 1 ? { reply: '我上一条已经给出了自我介绍，这里不再重复。', proposals: [], lookups: [] } : { reply: '大家好，我是……', proposals: [], lookups: [] });
    expect(seen.filter((s) => s.kind === 'reply')).toHaveLength(2);
    expect(sent.assistant.content).toBe('大家好，我是……');
  });
  it('grades well-known sources by code', () => {
    expect(gradeSource('Indeed Hiring Lab Q4 报告 https://www.hiringlab.org/2026/01', '观点', false)).toEqual({ dataType: '大样本数据', stake: true });
    expect(gradeSource('BLS 职业展望 https://www.bls.gov/ooh/', '转述', true)).toEqual({ dataType: '官方统计', stake: false });
    expect(gradeSource('365DataScience 岗位统计', '大样本数据', false)).toEqual({ dataType: '大样本数据', stake: true });
    expect(gradeSource('新东方留学文章 liuxue.xdf.cn', '官方统计', false)).toEqual({ dataType: '转述', stake: true });
    expect(gradeSource('一亩三分地 求职复盘', '观点', false)).toEqual({ dataType: '亲历者', stake: false });
    expect(gradeSource('某博客（转引，未见原文）', '大样本数据', false)).toEqual({ dataType: '转述', stake: false });
  });
  it('reuses the reality check when the same market question is asked again', async () => {
    const handle = (kind: string) => kind === 'route' ? { kind: 'market', situationKnown: true } : kind === 'pulse' ? { decisive: ['岗位数'], evidence } : kind === 'analysis' ? { notes: '分析' } : { reply: '偏难，入门岗位只占 3.2%。', proposals: [], lookups: [] };
    const first = await ask('跨境电商现在还能做吗？我有 3 年运营经验。', handle);
    const second = await ask('跨境电商现在还能做吗？我有 3 年运营经验。', handle);
    expect(first.seen.filter((s) => s.kind === 'pulse')).toHaveLength(1);
    expect(second.seen.filter((s) => s.kind === 'pulse')).toHaveLength(0);
    expect(second.seen.find((s) => s.kind === 'reply').req.system).toContain('面向 0-2 年经验的数据岗位只占 3.2%');
  });
  it('counts branches that start with 如果 whoever the subject is', () => {
    expect(branchCount('结论取决于两点。\n\n如果父母需要帮助达到 3 项：接来同住。\n\n如果不到 3 项：就近照护。')).toBe(2);
    expect(branchCount('如果你存款够：可以。如果你不够：先别。')).toBe(2);
    expect(branchCount('先别辞职，除非你确定如果失败也能承受。')).toBe(0);
  });
  it('does not force a rewrite when a later reply refers to the answer the user did see', async () => {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    await t.db.query("INSERT INTO chat_messages(conversation_id,role,content,created_at) VALUES ($1,'user','帮我写一段自我介绍。',now() - interval '1 minute'), ($1,'assistant','大家好，我是小王。',now() - interval '50 seconds')", [conv.id]);
    let calls = 0;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => { calls++; return answer({ reply: '我上一条已经给出了自我介绍，这里再精简一下：大家好，我是小王。', proposals: [], lookups: [] }) as any; });
    await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '再短一点。' });
    spy.mockRestore();
    expect(calls).toBe(1);
  });
  it('rejects calling a path easier from supply numbers alone', () => {
    expect(feasibilityWithoutOutcome('数据分析岗位是进入数据行业的较容易入口，美国样本中约 39.3% 的数据分析岗位为入门级。')).toContain('39.3%');
    expect(feasibilityWithoutOutcome('入门级岗位占比约 39%，但每个岗位约 900 人投递，面试率不到 3%，所以并不容易。')).toBeNull();
    expect(feasibilityWithoutOutcome('先拿数据分析岗，再转数据科学。')).toBeNull();
  });
});
