import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Chat-agent changes: change summaries for workflow / scout edits, and follow-up handling for decision and normal replies.
// The model is a fake: ai.generate is stubbed, so no real model calls happen.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
// 'verify' is the claim-by-claim check, 'calc' the decision-calculation input call and 'laws' the 六律 review (all added 2026-11-14).
const kindOf = (req: any) => req.schema?.properties?.points?.items?.properties?.basis ? 'opposing' : req.schema?.properties?.claims?.items?.properties?.verdict ? 'verify' : req.schema?.required?.includes('applicable') ? 'calc' : req.schema?.required?.includes('checks') ? 'laws' : req.schema?.required?.includes('situationKnown') ? 'route' : req.schema?.required?.includes('evidence') ? 'pulse' : req.schema?.required?.[0] === 'notes' ? 'analysis' : 'reply';

/** Stubs the decision pipeline by request kind ('route', 'pulse', 'analysis', 'reply') and sends one message. */
async function ask(content: string, handle: (kind: string, req: any, n: number) => unknown) {
  const seen: any[] = []; const count: Record<string, number> = {};
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    const kind = kindOf(req); count[kind] = (count[kind] ?? 0) + 1; seen.push({ kind, req });
    const out = handle(kind, req, count[kind]);
    if (out instanceof Error) throw out;
    return answer(out) as any;
  });
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const sent = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content, execution: 'review' })).body;
  spy.mockRestore();
  return { seen, sent };
}

/** The system prompt lists flows and scouts as "- wN「name」"; find the ref for one by its name. */
const refFor = (system: string, name: string) => {
  const m = [...system.matchAll(/- (w\d+)「([^」]+)」/g)].find((x) => x[2] === name);
  if (!m) throw new Error(`no ref for ${name} in prompt`);
  return m[1];
};

/** Every generate call returns a reply built from the system prompt (so refs can be looked up). */
function chatStub(build: (system: string) => { reply: string; proposals?: any[]; followups?: string[] }) {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    const out = build(req.system);
    return answer({ reply: out.reply, proposals: out.proposals ?? [], lookups: [], followups: out.followups ?? [] }) as any;
  });
}

const N = (id: string, type: string, config: Record<string, unknown> = {}, name = id) => ({ id, type, name, position: { x: 0, y: 0 }, config });
const E = (source: string, target: string, sourceHandle: string | null = null) => ({ id: `${source}-${target}`, source, target, sourceHandle });
const graph = () => ({
  nodes: [N('trigger', 'trigger', {}, '开始'), N('research', 'research', { question: '调研一下', depth: 'quick', output: 'text' }, '联网研究'), N('out', 'inbox', { title: '结果', body: '{{research.report}}' }, '发到收件箱')],
  edges: [E('trigger', 'research'), E('research', 'out')],
});

const evidence = [{ claim: '入门岗位', reality: '面向 0-2 年经验的数据岗位只占 3.2%', source: '某招聘平台研究报告', date: '2026-05', dataType: '大样本数据', stake: true }];

describe('update_workflow change summary', () => {
  const oldDescription = '每天早上读取日记和睡眠数据，整理成一份简短的晨间摘要，发到收件箱里以便查看。';
  let workflowId: string;
  let name: string;
  beforeAll(async () => {
    name = '说明改动测试流程';
    const wf = await t.call('POST', '/api/workflows', { name, graph: graph() });
    expect(wf.status).toBe(200);
    workflowId = wf.body.id;
    await t.db.query('UPDATE workflows SET description=$2 WHERE id=$1', [workflowId, oldDescription]);
  });

  it('a long description edit shows only the inserted part on a 说明： line, not the whole texts', async () => {
    const newDescription = oldDescription.replace('发到收件箱里', '并附上本周待办，发到收件箱里');
    const stub = chatStub((system) => ({
      reply: '好的，我把说明补充一下。',
      proposals: [{ kind: 'update_workflow', title: '补充说明', args: { workflow: refFor(system, name), description: newDescription } }],
    }));
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const msg = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '在流程说明里加上本周待办', execution: 'review' })).body;
    stub.mockRestore();
    const proposal = msg.assistant.proposals[0];
    const line = proposal.changes.find((c: string) => c.startsWith('说明：'));
    expect(line).toBeDefined();
    expect(line).toContain('并附上本周待办');
    expect(line).not.toContain('更新说明');
  });

  it('a description equal to the current one produces no 说明： line', async () => {
    const stub = chatStub((system) => ({
      reply: '说明没有变化。',
      proposals: [{ kind: 'update_workflow', title: '保持说明', args: { workflow: refFor(system, name), description: oldDescription } }],
    }));
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const msg = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '说明保持不变', execution: 'review' })).body;
    stub.mockRestore();
    const proposal = msg.assistant.proposals[0];
    expect(proposal.changes.some((c: string) => c.startsWith('说明：'))).toBe(false);
  });
});

describe('update_scout change summary', () => {
  const longMission = '每周从招聘网站和行业报告里收集数据分析岗位的最新要求，整理成清单，重点关注入门级岗位的技能变化。';
  let mapId: string;
  let scoutName: string;
  let scoutId: string;
  beforeAll(async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'mind', title: '斥候改动测试地图' })).body;
    mapId = map.map.id;
    scoutName = '任务改动测试斥候';
    const created = await t.call('POST', `/api/maps/${mapId}/scouts`, { templateId: 'questions', name: scoutName, mission: longMission });
    expect(created.status).toBe(200);
    scoutId = created.body.id;
  });

  it('a mission with a phrase appended at the end gives a 任务要求： line that says 末尾加上', async () => {
    const stub = chatStub((system) => ({
      reply: '好的，我加一条要求。',
      proposals: [{ kind: 'update_scout', title: '追加要求', args: { scout: refFor(system, scoutName), mission: `${longMission}并标出需要的证书` } }],
    }));
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const msg = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '斥候任务末尾加上证书', execution: 'review' })).body;
    stub.mockRestore();
    const proposal = msg.assistant.proposals[0];
    const line = proposal.changes.find((c: string) => c.startsWith('任务要求：'));
    expect(line).toBeDefined();
    expect(line).toContain('末尾加上');
  });

  it('an empty mission gives a 清空任务要求 line', async () => {
    const stub = chatStub((system) => ({
      reply: '好的，清空任务要求。',
      proposals: [{ kind: 'update_scout', title: '清空要求', args: { scout: refFor(system, scoutName), mission: '' } }],
    }));
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const msg = (await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: '清空斥候任务要求', execution: 'review' })).body;
    stub.mockRestore();
    const proposal = msg.assistant.proposals[0];
    expect(proposal.changes.some((c: string) => c.startsWith('清空任务要求'))).toBe(true);
  });
});

describe('decision replies: unverified estimates and follow-ups', () => {
  it('lists an unsourced statistic under the reply, calls reply once, and keeps 这些估算数字怎么核实？ first with at most 3 follow-ups', async () => {
    const { seen, sent } = await ask('数据科学家前景怎么样？', (kind) => {
      if (kind === 'route') return { kind: 'market', situationKnown: true };
      if (kind === 'calc') return { applicable: false, unit: '万元', tolerance: null, options: [] };
      if (kind === 'laws') return { checks: [] };
      if (kind === 'verify') return { claims: [] };
      if (kind === 'opposing') return { points: [] };
      if (kind === 'pulse') return { decisive: ['面向 0-2 年经验的岗位占比'], evidence };
      if (kind === 'analysis') return { notes: '分析' };
      return { reply: '前景偏弱。入门岗位只占 3.2%，行业缺口 45 万人。', proposals: [], lookups: [], followups: ['薪资怎么样？', '要学多久？', '门槛高吗？'] };
    });
    expect(seen.filter((s) => s.kind === 'reply')).toHaveLength(1);
    expect(sent.assistant.content).toContain('这些数字是估算');
    expect(sent.assistant.followups[0]).toBe('这些估算数字怎么核实？');
    expect(sent.assistant.followups.length).toBeLessThanOrEqual(3);
    expect(sent.assistant.followups).toEqual(expect.arrayContaining(['薪资怎么样？']));
    expect(sent.assistant.followups.filter((f: string) => ['薪资怎么样？', '要学多久？', '门槛高吗？'].includes(f)).length).toBe(2);
  });

  it('does not offer 这些估算数字怎么核实？ when no statistic is unsourced', async () => {
    const { sent } = await ask('数据科学家前景怎么样？', (kind) => {
      if (kind === 'route') return { kind: 'market', situationKnown: true };
      if (kind === 'calc') return { applicable: false, unit: '万元', tolerance: null, options: [] };
      if (kind === 'laws') return { checks: [] };
      if (kind === 'verify') return { claims: [] };
      if (kind === 'opposing') return { points: [] };
      if (kind === 'pulse') return { decisive: ['面向 0-2 年经验的岗位占比'], evidence };
      if (kind === 'analysis') return { notes: '分析' };
      return { reply: '前景偏弱。入门岗位只占 3.2%（某招聘平台研究报告，2026-05）。', proposals: [], lookups: [], followups: ['薪资怎么样？', '要学多久？', '门槛高吗？'] };
    });
    expect(sent.assistant.followups).not.toContain('这些估算数字怎么核实？');
  });
});

describe('normal replies: stray English in follow-ups', () => {
  it('a follow-up with stray English "easy" is saved as 会不会很容易？', async () => {
    const { sent } = await ask('帮我写一封请假邮件。', () => ({ reply: '好的，请假邮件如下。', proposals: [], lookups: [], followups: ['会不会很easy？', '要多久？'] }));
    expect(sent.assistant.followups).toContain('会不会很容易？');
  });
});
