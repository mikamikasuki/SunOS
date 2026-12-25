import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hnComments, realityDigest, researchReality } from '../../apps/server/src/research/reality.js';
import { setupTestApp, type TestApp } from './helpers.js';

// No network and no model: Hacker News is a fake fetcher and ai.generate is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'fake', effort: null }, durationMs: 1 });
const hnFetch = (async (url: string) => {
  expect(url).toContain('hn.algolia.com/api/v1/search');
  expect(url).toContain('tags=comment');
  return new Response(JSON.stringify({ hits: [
    { comment_text: '<p>Data science entry roles are brutal right now. We got 900 applicants for one junior DS opening, versus about 300 for junior SWE.</p>', created_at: '2026-05-02T10:00:00Z', objectID: '111', author: 'someone' },
    { comment_text: 'too short', created_at: '2026-05-02T10:00:00Z', objectID: '112', author: 'x' },
  ] }));
}) as unknown as typeof fetch;

const report = {
  firstPrinciples: '入门数据岗的供给远大于需求。',
  beliefs: [{ belief: 'CS 转数据分析更容易找工作', verdict: '不成立', reality: '2025-2026 年入门 DS 岗位投递比高于初级开发。', evidence: [{ platform: 'Hacker News', url: 'https://news.ycombinator.com/item?id=111', date: '2026-05-02', point: '一个初级 DS 岗 900 人投递' }] }],
  signals: [{ metric: '初级 DS 岗投递数', value: '约 900 人/岗', source: 'Hacker News 评论', date: '2026-05' }],
  markets: [
    { option: '数据科学', demand: '初级岗少', competition: '约 900 人/岗', trend: '收缩', verdict: '更难', source: 'Hacker News' },
    { option: '软件开发', demand: '初级岗较多', competition: '约 300 人/岗', trend: '相对稳定', verdict: '差不多', source: 'Hacker News' },
  ],
  voices: [{ platform: '一亩三分地', gist: '数据岗面试轮次更多', stance: '反对' }],
  implications: ['优先投软件开发岗'], caveats: ['发帖者多为求职受挫者'], platforms: ['一亩三分地', 'Reddit'],
};

describe('reality research', () => {
  it('keeps only substantial HN comments, as text with date and link, without usernames', async () => {
    const out = await hnComments(['data science jobs'], { fetcher: hnFetch });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ date: '2026-05-02', url: 'https://news.ycombinator.com/item?id=111' });
    expect(out[0].text).not.toContain('<p>');
    expect(JSON.stringify(out)).not.toContain('someone');
  });

  it('plans queries, passes HN evidence to a web call and returns a report', async () => {
    const calls: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      calls.push(req);
      if (req.system?.includes('不迷信权威')) return reply({ claims: [], worstCase: '', summary: '' }) as any;
      return reply(req.web ? report : { zh: ['CS 转数据分析 就业'], en: ['data science jobs'], beliefs: ['CS 转数据分析更容易找工作'], options: ['数据科学', '软件开发'] }) as any;
    });
    const r = await researchReality(t.ctx.ai, { question: 'CS 毕业转什么方向合适', fetcher: hnFetch });
    expect(calls).toHaveLength(3);
    expect(calls[2].system).toContain('不迷信权威');
    expect(calls[1].web).toBeTruthy();
    expect(calls[1].prompt).toContain('CS 转数据分析更容易找工作');
    expect(calls[1].prompt).toContain('900 applicants');
    expect(calls[1].system).toContain('小红书');
    expect(calls[1].system).toContain('Reddit');
    expect(calls[1].system).toContain('「技能能迁移」不等于「好找工作」');
    expect(calls[1].prompt).toContain('要逐个比较供需的方向：数据科学、软件开发');
    expect(r.beliefs[0].verdict).toBe('不成立');
    expect(r.searched).toMatchObject({ hnComments: 1, queries: ['CS 转数据分析 就业', 'data science jobs'] });
    expect(r.searched.platforms).toContain('Hacker News');
    const digest = realityDigest(r);
    expect(digest).toContain('「CS 转数据分析更容易找工作」→ 不成立');
    expect(digest).toContain('约 900 人/岗');
    expect(digest).toContain('- 数据科学：更难');
    spy.mockRestore();
  });

  it('digest is empty for a missing or malformed report', () => {
    expect(realityDigest(null)).toBe('');
    expect(realityDigest(true as any)).toBe('');
  });
});

describe('maps with field research', () => {
  const poll = async (id: string) => {
    for (let i = 0; i < 300; i++) {
      const d = (await t.call('GET', `/api/maps/${id}`)).body;
      if (['done', 'failed'].includes(d.map.meta.generation?.status)) return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('generation did not finish');
  };

  it('a life map is created at once, then researched, drafted with the findings and given a 全景 page', async () => {
    const calls: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      calls.push(req);
      if (req.feature === 'maps.reality') return reply(req.web ? report : { zh: ['转行'], en: [], beliefs: ['CS 转数据分析更容易找工作'] }) as any;
      if (req.schema?.properties?.nodes) return reply({ title: '转型规划', description: '一年内拿到开发岗', nodes: [{ ref: 'a', parent: 'root', kind: 'area', title: '职业' }, { ref: 'g', parent: 'a', kind: 'goal', title: '拿到初级开发 offer' }] }) as any;
      return reply({ situation: '应届', coreProblem: '供需', paths: [{ name: '软件开发', summary: '刷题投递', reality: '投递比低于 DS', fits: '会编程', cost: '3 个月', odds: '中' }], decisions: [], priorities: [], firstWeek: ['改简历'], risks: [], signals: [] }) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: 'CS 毕业转什么方向合适' });
    expect(res.status).toBe(200);
    expect(res.body.map.meta.generation.status).toBe('running');
    const d = await poll(res.body.map.id);
    expect(d.map.meta.generation.status).toBe('done');
    expect(d.map.meta.reality.beliefs[0].verdict).toBe('不成立');
    expect(d.map.meta.life.paths[0].name).toBe('软件开发');
    expect(d.nodes.map((n: any) => n.title)).toContain('拿到初级开发 offer');
    const draft = calls.find((c) => c.schema?.properties?.nodes);
    expect(draft.prompt).toContain('真实世界调研');
    expect(draft.prompt).toContain('第一性原理');
    const overview = calls.find((c) => c.schema?.properties?.coreProblem);
    expect(overview.prompt).toContain('不成立');
    spy.mockRestore();
  });

  it('a failed research step is recorded and the build still finishes', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.feature === 'maps.reality') throw new Error('搜索服务不可用');
      if (req.schema?.properties?.nodes) return reply({ title: '减重', nodes: [{ ref: 'a', parent: 'root', kind: 'area', title: '健康' }] }) as any;
      return reply({ situation: '', coreProblem: '', paths: [], decisions: [], priorities: [], firstWeek: [], risks: [], signals: [] }) as any;
    });
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'life', prompt: '今年减重 8kg' })).body.map.id);
    expect(d.map.meta.generation.status).toBe('done');
    expect(d.map.meta.generation.errors.join('')).toContain('真实反馈调研没有完成');
    expect(d.map.meta.life).toBeTruthy();
    spy.mockRestore();
  });

  it('a knowledge map with research puts the findings in front of the overview call', async () => {
    const calls: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      calls.push(req);
      if (req.feature === 'maps.reality') return reply(req.web ? report : { zh: [], en: [], beliefs: [] }) as any;
      return reply({ title: 'CS 去向', oneLiner: '', overview: '', intent: 'decide', domain: 'career', branches: [] }) as any;
    });
    const d = await poll((await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: 'CS 毕业转什么方向合适', depth: 'standard', reality: true })).body.map.id);
    const overview = calls.find((c) => c.schema?.properties?.branches);
    expect(overview.prompt).toContain('「CS 转数据分析更容易找工作」→ 不成立');
    expect(overview.system).toContain('第一性原理');
    expect(d.map.meta.reality.signals[0].value).toBe('约 900 人/岗');
    spy.mockRestore();
  });
});

describe('chat on a life map', () => {
  it('puts the 概览 and the field research into the prompt', async () => {
    const map = (await t.call('POST', '/api/maps', { kind: 'life', title: '转型' })).body;
    await t.ctx.db.query("UPDATE maps SET meta = meta || $2::jsonb WHERE id=$1", [map.map.id, JSON.stringify({ life: { situation: '应届 CS 毕业生', paths: [{ name: '软件开发', odds: '中' }], firstWeek: ['改简历'] }, reality: { asOf: '2026-10-24', question: 'q', firstPrinciples: '', beliefs: report.beliefs, markets: report.markets, signals: [], voices: [], implications: [], caveats: [], searched: { platforms: ['Reddit'], queries: [], hnComments: 0 } } })]);
    let prompt = '';
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => { prompt += JSON.stringify(req); return reply({ reply: '好', proposals: [], lookups: [] }) as any; });
    const conv = await t.call('POST', '/api/chat/conversations', { context: { mapId: map.map.id } });
    await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: '我该先做什么', context: { mapId: map.map.id } });
    expect(prompt).toContain('概览要点：现状 应届 CS 毕业生');
    expect(prompt).toContain('「CS 转数据分析更容易找工作」→ 不成立');
    spy.mockRestore();
  });
});

