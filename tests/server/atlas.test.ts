import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// ai.generate is stubbed on the live service; the stub answers by schema, like the real model would.
let t: TestApp;
let failBranch: string | null = null;
const BRANCHES = ['数学基础', '模型训练', '应用落地'];

const sunLens = { era: '算力便宜了', increments: ['小模型'], breakpoints: [{ title: '数据', detail: '专业数据没被整理' }], narrative: 'AI 助手', global: '美国领先', firstMoves: ['跑一个开源模型'], risks: ['炒作'] };

function stub(req: any): any {
  const props = req.schema?.properties ?? {};
  const json = (v: unknown) => ({ text: JSON.stringify(v), json: v, usage: { inputTokens: 5, outputTokens: 5, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });
  if (props.concepts) {
    const m = String(req.prompt).match(/现在请深入展开第 \d+ 个分支「(.+?)」/);
    const title = m?.[1] ?? '?';
    if (title === failBranch) throw new Error('模型暂时不可用');
    return json({
      concepts: [
        { ref: 'c1', parent: 'root', title: `${title}核心概念`, summary: '核心', level: '入门', estimate: '30 分钟' },
        { ref: 'c2', parent: 'c1', title: `${title}实践`, summary: '动手', level: '进阶' },
      ],
      project: { title: `${title}小项目`, summary: '做一个小东西' },
      links: [{ from: 'c1', to: 'c2' }],
    });
  }
  if (props.paths) {
    return json({
      paths: [
        { name: '快速了解', audience: '新手', duration: '1 小时', description: '建立全局认识', steps: [{ title: '数学基础核心概念', why: '先懂数学' }, { title: '不存在的知识点', why: 'x' }] },
        { name: '系统入门', audience: '新手', duration: '一周', description: '系统学', steps: [{ title: '模型训练核心概念', why: '再学训练' }] },
      ],
      prerequisites: [{ from: '数学基础核心概念', to: '模型训练核心概念' }],
    });
  }
  if (props.explanation) {
    return json({
      oneLiner: '一句话', intuition: '直觉', explanation: '讲解内容', example: '例子', misconceptions: ['误解'], connections: [{ title: '相邻', relation: '关系' }],
      checkQuestions: ['问题1'], deeperTopics: [{ title: '深入', summary: 's' }], sunTake: '孙学视角',
    });
  }
  // The landscape (atlas) call.
  return json({
    title: '机器学习', oneLiner: '让机器从数据中学规律', overview: '概述', whyLearn: '为什么', history: [{ when: '1950', event: '图灵' }],
    branches: BRANCHES.map((b) => ({ title: b, summary: `${b}的概要`, why: '因为重要', level: '入门' })),
    people: [{ name: '某人', contribution: '贡献' }], misconceptions: [{ myth: 'm', truth: 't' }], adjacent: [{ field: '统计', relation: '相关' }],
    glossary: [{ term: '模型', definition: '一个函数' }], frontier: [{ question: 'q', note: 'n' }], starterQuestions: ['为什么'],
    sunLens: props.sunLens ? sunLens : undefined,
  });
}

beforeAll(async () => {
  t = await setupTestApp();
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => stub(req) as any);
}, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

async function pollUntil(mapId: string, done: (meta: any) => boolean, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await t.call('GET', `/api/maps/${mapId}`);
    const generation = res.body.map.meta.generation;
    if (done(generation)) return res.body;
    if (Date.now() > deadline) throw new Error(`atlas still ${JSON.stringify(generation)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('i. atlas generation', () => {
  let mapId = '';

  it('POST /api/maps/generate with kind knowledge returns at once with status running', async () => {
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '机器学习入门' });
    expect(res.status).toBe(200);
    expect(res.body.map.kind).toBe('knowledge');
    expect(res.body.map.meta.generation.status).toBe('running');
    mapId = res.body.map.id;
  });

  it('the background build finishes: branches, concepts, sunLens, paths and prerequisites are all written', async () => {
    const body = await pollUntil(mapId, (g) => g?.status === 'done' || g?.status === 'failed');
    const gen = body.map.meta.generation;
    expect(gen.status).toBe('done');
    expect(gen.stage).toBe('done');
    expect(gen.branchesTotal).toBe(3);
    expect(gen.branchesDone).toBe(3);
    expect(gen.errors).toEqual([]);

    expect(body.map.title).toBe('机器学习');
    expect(body.map.meta.atlas.sunLens).toEqual(sunLens);
    expect(body.map.meta.atlas.branches).toBeUndefined();

    const nodes = body.nodes as any[];
    const root = nodes.find((n) => !n.parentId);
    const branches = nodes.filter((n) => n.parentId === root.id);
    expect(branches.map((b) => b.title)).toEqual(BRANCHES);
    expect(branches.every((b) => b.kind === 'module')).toBe(true);
    expect(branches[0].data.level).toBe('入门');

    for (const b of branches) {
      const kids = nodes.filter((n) => n.parentId === b.id);
      expect(kids.map((k) => k.title)).toEqual(expect.arrayContaining([`${b.title}核心概念`, `${b.title}小项目`]));
      const concept = kids.find((k) => k.title === `${b.title}核心概念`);
      expect(concept.kind).toBe('concept');
      expect(concept.data.estimate).toBe('30 分钟');
      // The second-level concept hangs under the first one.
      const sub = nodes.find((n) => n.title === `${b.title}实践`);
      expect(sub.parentId).toBe(concept.id);
    }

    expect(body.map.meta.atlas.paths).toHaveLength(2);
    const quick = body.map.meta.atlas.paths[0];
    expect(quick.steps).toHaveLength(1);
    const target = nodes.find((n) => n.title === '数学基础核心概念');
    expect(quick.steps[0].nodeId).toBe(target.id);

    const links = (await t.db.query("SELECT l.kind, s.title AS src, d.title AS dst FROM map_links l JOIN map_nodes s ON s.id=l.source_id JOIN map_nodes d ON d.id=l.target_id WHERE l.map_id=$1", [mapId])).rows;
    expect(links).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'prerequisite', src: '数学基础核心概念', dst: '模型训练核心概念' }),
      expect.objectContaining({ kind: 'prerequisite', src: '数学基础核心概念', dst: '数学基础实践' }),
    ]));
  });

  it('lessons append up to three layers, set status doing, and a fourth returns 400 LESSON_MAX', async () => {
    const node = (await t.db.query("SELECT id FROM map_nodes WHERE map_id=$1 AND title='数学基础核心概念'", [mapId])).rows[0];
    const lessonsOf = async () => ((await t.call('GET', `/api/maps/${mapId}`)).body.nodes as any[]).find((n) => n.id === node.id);
    for (let i = 1; i <= 3; i++) {
      const res = await t.call('POST', `/api/maps/${mapId}/nodes/${node.id}/lesson`, {});
      expect(res.status).toBe(200);
      expect(res.body.data.lessons).toHaveLength(i);
      expect(res.body.data.lessons[i - 1].layer).toBe(i);
    }
    const after = await lessonsOf();
    expect(after.data.lessons.map((l: any) => l.title)).toEqual(['入门', '深入', '专家']);
    expect(after.data.lessons[0].sunTake).toBe('孙学视角');
    expect(after.status).toBe('doing');

    const fourth = await t.call('POST', `/api/maps/${mapId}/nodes/${node.id}/lesson`, {});
    expect(fourth.status).toBe(400);
    expect(fourth.body.error.code).toBe('LESSON_MAX');
    expect((await lessonsOf()).data.lessons).toHaveLength(3);
  });

  it('a failing branch is recorded in errors and the build still finishes as done', async () => {
    failBranch = '模型训练';
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '另一个领域' });
    const id = res.body.map.id as string;
    const body = await pollUntil(id, (g) => g?.status === 'done' || g?.status === 'failed');
    failBranch = null;
    const gen = body.map.meta.generation;
    expect(gen.status).toBe('done');
    expect(gen.errors.some((e: string) => e.includes('模型训练') && e.includes('模型暂时不可用'))).toBe(true);
    expect(gen.branchesDone).toBe(3);
  });
});
