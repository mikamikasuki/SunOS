import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { exploreTemplates } from '../../apps/server/src/workflows/explore-templates.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// The model is stubbed by prompt content; the tool nodes (compare, calc, cite, extract) run for real.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const reply = (json: unknown, text = typeof json === 'string' ? json : JSON.stringify(json)) => ({
  text, json: typeof json === 'string' ? null : json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'fake', effort: null }, durationMs: 1,
});

const scored = {
  criteria: [{ name: '薪资', weight: 3, higherIsBetter: true }, { name: '稳定', weight: 2, higherIsBetter: true }, { name: '通勤', weight: 1, higherIsBetter: false }],
  options: [{ name: '大厂', scores: { 薪资: 8, 稳定: 9, 通勤: 6 } }, { name: '创业', scores: { 薪资: 6, 稳定: 3, 通勤: 2 } }],
  reasoning: '大厂薪资和稳定都更好，创业公司通勤更短。', unknowns: ['期权行权价'],
};

async function fromTemplate(id: string) {
  const wf = await t.call('POST', '/api/workflows', { templateId: id });
  expect(wf.status).toBe(200);
  expect((await t.call('GET', `/api/workflows/${wf.body.id}`)).body.issues).toEqual([]);
  return wf.body.id as string;
}

describe('explore workflow templates', () => {
  it('all six validate against the engine', async () => {
    expect(exploreTemplates.map((x) => x.id)).toEqual(['explore-research', 'explore-compare', 'explore-decide', 'explore-plan', 'explore-learn', 'explore-writeup']);
    for (const tpl of exploreTemplates) await fromTemplate(tpl.id);
  });

  it('compare: the ranking comes from the compare node, not the model', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => (req.prompt.includes('计算结果') ? reply('结论文字') : reply(scored)) as any);
    const id = await fromTemplate('explore-compare');
    const started = await t.call('POST', `/api/workflows/${id}/run`, { input: { question: '选哪个 offer', options: '大厂\n创业' } });
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    const rank = run.steps.find((s: any) => s.nodeId === 'rank').output;
    expect(rank.winner).toBe('大厂');
    expect(rank.ranked[0].total).toBeCloseTo(83.3, 1);
    const writePrompt = spy.mock.calls.map((c: any) => c[0].prompt).find((p: string) => p.includes('计算结果'));
    expect(writePrompt).toContain('1. 大厂：83.3 分');
    expect(writePrompt).toContain('期权行权价');
    spy.mockRestore();
  });

  it('decide: a clear lead records the decision and skips the to-do branch', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => (req.prompt.includes('事前') || req.prompt.includes('被证明是错的') ? reply({ analysis: '风险在于裁员。', checks: ['问清试用期'] }) : reply(scored)) as any);
    const id = await fromTemplate('explore-decide');
    const run = await waitForRun(t, (await t.call('POST', `/api/workflows/${id}/run`, { input: { decision: '换工作', options: '大厂\n创业' } })).body.runId);
    expect(run.status).toBe('succeeded');
    expect(run.steps.find((s: any) => s.nodeId === 'record').status).toBe('succeeded');
    expect(run.steps.find((s: any) => s.nodeId === 'todo')?.status ?? 'skipped').toBe('skipped');
    spy.mockRestore();
  });

  it('plan: a bad model number fails the calc step with an actionable message', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply({ milestones: [{ title: '基础', hours: 'abc' }], tasks: [], risks: [], markdown: '' }) as any);
    const id = await fromTemplate('explore-plan');
    const failed = await waitForRun(t, (await t.call('POST', `/api/workflows/${id}/run`, { input: { goal: '学会 K8s', days: '56', hours: '5' } })).body.runId);
    expect(failed.status).toBe('failed');
    expect(failed.steps.find((s: any) => s.nodeId === 'budget').error).toContain('「里程碑工时」的列表');
    spy.mockRestore();
  });

  it('plan: a failed model call resumes from that step and the time budget is calculated', async () => {
    let n = 0;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async () => {
      if (n++ === 0) throw new Error('模型超时');
      return reply({ milestones: [{ title: '基础', done: '能跑通', hours: 20 }, { title: '上线', done: '服务迁移完成', hours: 10 }], tasks: [{ title: '装环境', dueInDays: 1 }], risks: ['时间被挤占'], markdown: '计划正文' }) as any;
    });
    const id = await fromTemplate('explore-plan');
    const started = await t.call('POST', `/api/workflows/${id}/run`, { input: { goal: '学会 K8s', days: '56', hours: '5' } });
    expect((await waitForRun(t, started.body.runId)).status).toBe('failed');
    const res = await t.call('POST', `/api/runs/${started.body.runId}/resume`, {});
    const resumed = await waitForRun(t, res.body.runId);
    // Only the trigger succeeded before the failure; its snapshot (date, input) is reused so the continuation keeps them.
    expect(res.body.reused).toBe(1);
    expect(resumed.status).toBe('succeeded');
    expect(n).toBe(2);
    expect(resumed.steps.find((s: any) => s.nodeId === 'budget').output.values).toMatchObject({ 总工时: 30, 可用工时: 40, 缓冲: 10, 缓冲比例: 33.3, 需要周数: 6 });
    expect(resumed.steps.find((s: any) => s.nodeId === 'create').output.count).toBe(1);
    spy.mockRestore();
  });

  it('research: citations are numbered and deduplicated by the cite node', async () => {
    const systems: string[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => (systems.push(req.system ?? ''), req.web
      ? reply({ report: '2026年1月起门槛降到 15%。[1]', sources: [{ title: 'A', url: 'https://a.org/x?utm_source=z' }, { title: 'A2', url: 'https://a.org/x' }] })
      : reply('报告正文')) as any);
    const id = await fromTemplate('explore-research');
    const run = await waitForRun(t, (await t.call('POST', `/api/workflows/${id}/run`, { input: { question: '政策' } })).body.runId);
    expect(run.status).toBe('succeeded');
    expect(run.steps.find((s: any) => s.nodeId === 'refs').output.sources).toHaveLength(1);
    expect(run.steps.find((s: any) => s.nodeId === 'facts').output.dates[0].date).toBe('2026-01');
    // Research does not take authority on trust: retold numbers are traced to whoever measured them.
    expect(systems.some((x) => x.includes('最初是谁测的') && x.includes('专门搜过反面证据'))).toBe(true);
    spy.mockRestore();
  });
});

describe('per-domain section settings', () => {
  it('validates, persists and removes disabled sections from the generation schema', async () => {
    expect((await t.call('PUT', '/api/maps/packs/law/sections', { disabled: ['nope'] })).status).toBe(400);
    const packs = (await t.call('GET', '/api/maps/packs')).body.items;
    const all = packs.find((p: any) => p.id === 'law').sectionSpecs.map((x: any) => x.id);
    expect((await t.call('PUT', '/api/maps/packs/law/sections', { disabled: all })).body.error.code).toBe('NO_SECTIONS');
    expect((await t.call('PUT', '/api/maps/packs/missing/sections', { disabled: [] })).status).toBe(404);
    expect((await t.call('PUT', '/api/maps/packs/law/sections', { disabled: ['debates'] })).status).toBe(200);
    const law = (await t.call('GET', '/api/maps/packs')).body.items.find((p: any) => p.id === 'law');
    expect(law.sectionSpecs.find((x: any) => x.id === 'debates').enabled).toBe(false);

    const schemas: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      schemas.push(req.schema);
      return reply(req.schema?.description === '深入板块'
        ? { evidence: [{ title: '证据', detail: '劳动合同法第 47 条规定经济补偿按工作年限计算。' }] }
        : { title: '辞退维权', oneLiner: '', overview: '概览', branches: [{ title: '劳动补偿', summary: '补偿规则', why: '判断权益', level: '入门' }], intent: 'solve', domain: 'law' }) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '公司辞退不给补偿', domain: 'law', depth: 'standard' });
    expect(res.status).toBe(200);
    let detail: any;
    for (let i = 0; i < 100; i++) {
      detail = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body;
      if (['done', 'failed'].includes(detail.map.meta.generation?.status)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const sectionsSchema = schemas.find((x) => x?.description === '深入板块');
    expect(sectionsSchema).toBeTruthy();
    expect(Object.keys(sectionsSchema.properties)).not.toContain('debates');
    expect(Object.keys(sectionsSchema.properties)).toContain('evidence');
    expect(detail.map.meta.atlas.sections.map((x: any) => x.id)).toEqual(['evidence']);
    spy.mockRestore();
    await t.call('PUT', '/api/maps/packs/law/sections', { disabled: [] });
  });
});

describe('test database setup cleanup', () => {
  it('drops only the generated database when setup fails after creation', async () => {
    let failedDbName = '';
    await expect(setupTestApp({
      afterDatabaseCreated: (dbName) => {
        failedDbName = dbName;
        throw new Error('SYNTHETIC_SETUP_FAILURE');
      },
    })).rejects.toThrow('SYNTHETIC_SETUP_FAILURE');
    expect(failedDbName).toMatch(/^sunos_test_[a-f0-9]+$/);
    const failedDb = await t.db.query('SELECT 1 FROM pg_database WHERE datname=$1', [failedDbName]);
    const activeDb = await t.db.query('SELECT 1 FROM pg_database WHERE datname=$1', [t.dbName]);
    expect(failedDb.rowCount).toBe(0);
    expect(activeDb.rowCount).toBe(1);
  });
});

describe('deepen on demand', () => {
  const waitDone = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const d = (await t.call('GET', `/api/maps/${id}`)).body;
      if (d.map.meta.generation?.status && d.map.meta.generation.status !== 'running') return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('deepen did not finish');
  };

  it('adds a level inside one branch only, then stops when nothing new comes back', async () => {
    const map = (await t.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: '# 劳动维权\n- 证据\n  - 工资流水\n  - 考勤记录\n- 仲裁\n  - 申请书\n  - 开庭\n' })).body;
    const evidence = map.nodes.find((n: any) => n.title === '证据');
    let n = 0;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      const title = /要点：「(.+?)」/.exec(req.prompt)?.[1] ?? '';
      n++;
      return reply({ items: [{ title: `${title}的取得方式`, summary: '向公司人事或银行申请打印。' }, { title: `${title}的证明力`, summary: '需要和其他证据互相印证。' }], noNewInfo: false }) as any;
    });
    const res = await t.call('POST', `/api/maps/${map.map.id}/deepen`, { nodeId: evidence.id, calls: 4 });
    expect(res.status).toBe(200);
    expect(res.body.budget.maxLevel).toBe(3);
    const after = await waitDone(map.map.id);
    const added = after.nodes.filter((x: any) => /取得方式|证明力/.test(x.title));
    expect(added.length).toBe(4);
    const parents = new Set(added.map((x: any) => after.nodes.find((p: any) => p.id === x.parentId).title));
    expect([...parents].sort()).toEqual(['工资流水', '考勤记录']);
    expect(after.map.meta.generation.deepen.stoppedBy).toBe('no-candidates');
    spy.mockRestore();

    const spy2 = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply({ items: [], noNewInfo: true }) as any);
    await t.call('POST', `/api/maps/${map.map.id}/deepen`, { calls: 10 });
    const again = await waitDone(map.map.id);
    expect(again.map.meta.generation.deepen.stoppedBy).toBe('diminishing');
    expect(again.map.meta.generation.deepen.calls).toBe(3);
    spy2.mockRestore();
  });

  it('corrects a wrong sentence in the node itself instead of adding a 「修正」 child', async () => {
    const map = (await t.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: '# 时效\n- 仲裁\n  - 时效期间\n' })).body;
    const leaf = map.nodes.find((n: any) => n.title === '时效期间');
    await t.ctx.db.query('UPDATE map_nodes SET summary=$2 WHERE id=$1', [leaf.id, '仲裁时效为两年，从知道权利被侵害之日起算。']);
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(reply({ items: [{ title: '中止与中断', summary: '申请调解会中断时效。' }, { title: '起算点的证据', summary: '保留解除通知。' }], noNewInfo: false, fix: { find: '仲裁时效为两年', replace: '仲裁时效为一年' } }) as any);
    await t.call('POST', `/api/maps/${map.map.id}/deepen`, { nodeId: leaf.id, calls: 1 });
    const after = await waitDone(map.map.id);
    expect(after.nodes.find((n: any) => n.id === leaf.id).summary).toBe('仲裁时效为一年，从知道权利被侵害之日起算。');
    expect(after.map.meta.generation.deepen.fixed).toBe(1);
    spy.mockRestore();
  });

  it('refuses while the map is still generating', async () => {
    const map = (await t.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: '# X\n- a\n' })).body;
    await t.ctx.db.query("UPDATE maps SET meta = jsonb_set(meta, '{generation}', '{\"status\":\"running\"}') WHERE id=$1", [map.map.id]);
    expect((await t.call('POST', `/api/maps/${map.map.id}/deepen`, {})).status).toBe(409);
  });
});

describe('section dedupe after branches', () => {
  it('drops section items that repeat a node and keeps ones that elaborate it', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.description === '深入板块') return reply({ evidence: [{ title: '经济补偿', detail: '重复的条目。' }, { title: '经济补偿的计算基数', detail: '按离职前 12 个月平均工资计算。' }], cases: [{ title: '经济补偿', detail: '只有这一条也要保留。' }] }) as any;
      if (req.schema?.properties?.concepts) return reply({ concepts: [{ ref: 'c1', parent: 'root', title: '经济补偿', summary: 'N 个月工资。' }] }) as any;
      return reply({ title: '辞退维权', oneLiner: '', overview: '概览', intent: 'solve', domain: 'law', branches: [{ title: '补偿', summary: '能拿多少', why: '', level: '入门' }] }) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '辞退补偿', domain: 'law', depth: 'standard' });
    let detail: any;
    for (let i = 0; i < 200; i++) {
      detail = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body;
      if (['done', 'failed'].includes(detail.map.meta.generation?.status)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(detail.nodes.map((n: any) => n.title)).toContain('经济补偿');
    const sections = Object.fromEntries(detail.map.meta.atlas.sections.map((x: any) => [x.id, x.items.map((i: any) => i.title)]));
    expect(sections.evidence).toEqual(['经济补偿的计算基数']);
    expect(sections.cases).toEqual(['经济补偿']);
    expect(detail.map.meta.generation.sectionDuplicates).toBe(1);
    spy.mockRestore();
  });
});

describe('consistency pass', () => {
  it('replaces conflicting snippets by ref, ignores unknown refs and snippets, and strips an unclosed code fence', async () => {
    let prompt = '';
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.properties?.conflicts) {
        prompt = req.prompt;
        const n = /\[(n\d+)\] 咖啡因：/.exec(req.prompt)![1];
        const sref = /\[(s\d+)\] （[^）]+）咖啡因截止/.exec(req.prompt)![1];
        return reply({ conflicts: [{ topic: '咖啡因截止时间', resolution: '统一为下午 2 点', edits: [{ ref: n, find: '入睡前 8 小时不喝', replace: '下午 2 点以后不喝咖啡' }, { ref: sref, find: '入睡前 4 小时不喝', replace: '下午 2 点以后不喝咖啡和浓茶' }, { ref: 'n999', find: '不存在', replace: 'x' }, { ref: n, find: '原文里没有的片段', replace: 'x' }] }] }) as any;
      }
      if (req.schema?.description === '深入板块') return reply({ evidence: [{ title: '咖啡因截止', detail: '入睡前 4 小时不喝。' }] }) as any;
      if (req.schema?.properties?.concepts) return reply({ concepts: [{ ref: 'c1', parent: 'root', title: '咖啡因', summary: '入睡前 8 小时不喝。' }, { ref: 'c2', parent: 'root', title: '午睡', summary: '不超过 20 分钟。```python\nimport time' }] }) as any;
      return reply({ title: '失眠', oneLiner: '', overview: '概览', intent: 'solve', domain: 'health', branches: [{ title: '睡眠卫生', summary: '习惯', why: '', level: '入门' }] }) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '失眠', domain: 'health', depth: 'standard' });
    let d: any;
    for (let i = 0; i < 200; i++) {
      d = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body;
      if (['done', 'failed'].includes(d.map.meta.generation?.status)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(d.nodes.find((x: any) => x.title === '咖啡因').summary).toBe('下午 2 点以后不喝咖啡。');
    expect(d.nodes.find((x: any) => x.title === '午睡').summary).toBe('不超过 20 分钟。');
    expect(d.map.meta.atlas.sections[0].items[0].detail).toBe('下午 2 点以后不喝咖啡和浓茶。');
    expect(d.map.meta.generation.reconcile).toMatchObject({ conflicts: 1, edits: 2 });
    expect(prompt).not.toContain('import time');
    spy.mockRestore();
  });
});

describe('overview generation failure', () => {
  it('fails after one malformed structured output call', async () => {
    let overviewCalls = 0;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.properties?.branches) {
        overviewCalls++;
        throw new Error('error_max_structured_output_retries');
      }
      return reply({ title: '重试', oneLiner: '', overview: '概览', intent: 'learn', domain: 'general', branches: [] }) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '重试测试', depth: 'standard' });
    let d: any;
    for (let i = 0; i < 200; i++) { d = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body; if (['done', 'failed'].includes(d.map.meta.generation?.status)) break; await new Promise((r) => setTimeout(r, 25)); }
    expect(d.map.meta.generation.status).toBe('failed');
    expect(overviewCalls).toBe(1);
    expect(d.map.meta.generation.error).toContain('error_max_structured_output_retries');
    spy.mockRestore();
  });
});

describe('consistency pass: overview, unanswered questions, clean summaries', () => {
  it('edits the overview and long entries in place, adds a branch for an unanswered question and cleans echoed or repeated text', async () => {
    let calls = 0;
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.properties?.conflicts) {
        calls++;
        expect(req.prompt).toContain('[o0] （概览）保本约 64 单');
        // A figure past the excerpt cut is still shown, so the model can align it.
        expect(req.prompt).toContain('第 25 项成本');
        const n = /\[(n\d+)\] 保本测算：/.exec(req.prompt)![1];
        return reply({ conflicts: [
          { topic: '保本单量', resolution: '统一为 71 单', edits: [{ ref: 'o0', find: '保本约 64 单/天，按月固定成本 4 万、单笔贡献 21 元', replace: '保本约 71 单/天，按月固定成本 4.2 万、单笔贡献 19.8 元（见 n0）' }] },
          { topic: '固定成本', resolution: '4.2 万', edits: [{ ref: n, find: '第 25 项成本按月测算', replace: '第 25 项成本按 4.2 万固定成本测算' }] },
          { topic: '片段', resolution: 'x', edits: [{ ref: 'o0', find: '概览里没有这句', replace: '太短' }] },
        ] }) as any;
      }
      // The model claims the doctor question is covered by a one-line node; code must not accept that.
      if (req.schema?.properties?.questions) return reply({ questions: [{ question: '开烘焙店多久回本', covered: true, answeredBy: '保本测算', title: '回本', answer: 'x' }, { question: '怎么说服他去看医生', covered: true, answeredBy: '选址', title: '怎么劝家人去看医生', answer: '先说具体症状，再约好时间陪他去。' }, { question: '店面选在哪里人流够', covered: false, title: '选址', answer: '早晚高峰各数三天人流。' }] }) as any;
      if (req.schema?.properties?.concepts) return reply({ concepts: [{ ref: 'c1', parent: 'root', title: '保本测算', summary: '保本测算：每天约 71 单。每天约 71 单。房租占大头。' + Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 项成本按月测算，和毛利一起核对。`).join('') }, { ref: 'c2', parent: 'root', title: '选址', summary: '看人流。' }] }) as any;
      if (req.schema?.description === '深入板块') return reply({}) as any;
      return reply({ title: '开烘焙店', oneLiner: '', overview: '保本约 64 单/天，按月固定成本 4 万、单笔贡献 21 元计算。开店前先核对房租和人工。', intent: 'decide', domain: 'business', branches: [{ title: '成本', summary: '钱', why: '', level: '入门' }] }) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '开烘焙店多久回本？怎么说服他去看医生', depth: 'standard' });
    let d: any;
    for (let i = 0; i < 200; i++) { d = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body; if (['done', 'failed'].includes(d.map.meta.generation?.status)) break; await new Promise((r) => setTimeout(r, 25)); }
    expect(calls).toBe(1);
    expect(d.map.meta.atlas.overview).toContain('71 单');
    expect(d.map.meta.atlas.overview).not.toContain('n0');
    expect(d.nodes.find((n: any) => !n.parentId).notes).toContain('71 单');
    const calc = d.nodes.find((n: any) => n.title === '保本测算').summary;
    expect(calc.startsWith('每天约 71 单。房租占大头。')).toBe(true);
    // The edit lands inside the full text; nothing past the excerpt is lost.
    expect(calc).toContain('第 25 项成本按 4.2 万固定成本测算');
    expect(calc).toContain('第 30 项成本按月测算');
    expect(d.map.meta.atlas.overview).toBe('保本约 71 单/天，按月固定成本 4.2 万、单笔贡献 19.8 元计算。开店前先核对房租和人工。');
    expect(d.nodes.some((n: any) => n.title === '回本')).toBe(false);
    const added = d.nodes.find((n: any) => n.title === '怎么劝家人去看医生');
    expect(added.summary).toContain('陪他去');
    expect(d.map.meta.generation.reconcile.added).toEqual(['怎么劝家人去看医生', '选址']);
    // An answer titled like an existing branch goes under it instead of repeating the branch.
    expect(d.nodes.filter((n: any) => n.title === '选址')).toHaveLength(1);
    const site = d.nodes.find((n: any) => n.title === '选址');
    expect(d.nodes.find((n: any) => n.title === '店面选在哪里人流够').parentId).toBe(site.id);
    spy.mockRestore();
  });
});

describe('same-titled siblings', () => {
  it('merge into the first one, keeping children and extra text', async () => {
    const { mergeTwins } = await import('../../apps/server/src/maps/atlas.js');
    const map = (await t.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: '# 房贷\n- 总利息差\n  - 等额本息\n- 机会成本\n' })).body;
    const root = map.nodes.find((n: any) => !n.parentId);
    // A second branch with the same title, as a later stage would add it.
    const dup = (await t.ctx.db.query("INSERT INTO map_nodes(map_id,parent_id,kind,title,summary,position) VALUES ($1,$2,'module','总利息 差','等额本金总利息少约 7 万。',9) RETURNING id", [map.map.id, root.id])).rows[0];
    await t.ctx.db.query("INSERT INTO map_nodes(map_id,parent_id,kind,title,position) VALUES ($1,$2,'concept','等额本金',0)", [map.map.id, dup.id]);
    expect(await mergeTwins(t.ctx.db, map.map.id)).toBe(1);
    const d = (await t.call('GET', `/api/maps/${map.map.id}`)).body;
    const keep = d.nodes.filter((n: any) => n.title.replace(/\s/g, '') === '总利息差');
    expect(keep).toHaveLength(1);
    expect(d.nodes.filter((n: any) => n.parentId === keep[0].id).map((n: any) => n.title).sort()).toEqual(['等额本息', '等额本金']);
    expect(keep[0].summary).toContain('少约 7 万');
  });
});

describe('overview branches', () => {
  it('builds a branch listed twice by the overview only once', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.properties?.branches) return reply({ title: '家常菜', oneLiner: '', overview: '概览', intent: 'learn', domain: 'general', branches: [{ title: '刀工基础', summary: 'a', why: '', level: '入门' }, { title: '刀工 基础', summary: 'b', why: '', level: '入门' }, { title: '油温与火候', summary: 'c', why: '', level: '入门' }] }) as any;
      return reply({}) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '学做家常菜', depth: 'standard' });
    let d: any;
    for (let i = 0; i < 200; i++) { d = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body; if (['done', 'failed'].includes(d.map.meta.generation?.status)) break; await new Promise((r) => setTimeout(r, 25)); }
    const root = d.nodes.find((n: any) => !n.parentId);
    expect(d.nodes.filter((n: any) => n.parentId === root.id).map((n: any) => n.title)).toEqual(['刀工基础', '油温与火候']);
    spy.mockRestore();
  });
});

describe('consistency pass retry', () => {
  it('retries once with a compact listing after a timeout and records it', async () => {
    const prompts: string[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.properties?.conflicts) {
        prompts.push(req.prompt);
        if (prompts.length === 1) throw new Error('模型请求超时或已取消');
        return reply({ conflicts: [] }) as any;
      }
      if (req.schema?.properties?.questions) return reply({ questions: [] }) as any;
      if (req.schema?.properties?.concepts) return reply({ concepts: [{ ref: 'a', parent: 'root', title: '甲', summary: '一'.repeat(280) }, { ref: 'b', parent: 'root', title: '乙', summary: '二' }] }) as any;
      if (req.schema?.description === '深入板块') return reply({}) as any;
      return reply({ title: '重试', oneLiner: '', overview: '概览', intent: 'learn', domain: 'general', branches: [{ title: '分支', summary: 's', why: '', level: '入门' }] }) as any;
    });
    const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: '重试测试', depth: 'standard' });
    let d: any;
    for (let i = 0; i < 200; i++) { d = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body; if (['done', 'failed'].includes(d.map.meta.generation?.status)) break; await new Promise((r) => setTimeout(r, 25)); }
    expect(prompts).toHaveLength(2);
    expect(prompts[1].length).toBeLessThan(prompts[0].length);
    expect(d.map.meta.generation.reconcile).toMatchObject({ conflicts: 0, retried: '模型请求超时或已取消' });
    expect(d.map.meta.generation.errors).toEqual([]);
    spy.mockRestore();
  });
});

