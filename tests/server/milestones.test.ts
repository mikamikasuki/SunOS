import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkMilestones, milestonesMarkdown, settleMilestones } from '../../apps/server/src/thinking/milestones.js';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// 实践检验论 (thinking/milestones.ts): a life plan checked against its own signals and risk warnings.
// Part A is pure. Part B calls checkMilestones with a stub AI. Part C runs the life-milestones template and the
// milestone_check node on an isolated throwaway database with the model stubbed. Part D checks the suggestion rule.
// No real model calls.

const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' }, durationMs: 1 });

const SIGNALS = ['每周跑步三次', '存款超过两万', '写完第一章初稿'];
const RISKS = [
  { risk: '工作忙到没有时间运动', signal: '连续两周跑步不到一次', response: '把跑步排进日程，每次二十分钟' },
  { risk: '开销失控', signal: '月底账户余额低于五千', response: '每月初先转出储蓄' },
];
const RECORDS = [
  '完成：写完第一章初稿（周三晚上）',
  '未完成：每周跑步三次',
  '2026-11-10 周记：这周读完了一本书，已经存了两千元。',
].join('\n');

describe('settleMilestones (pure)', () => {
  it('a reached verdict with a quote that is in the records is kept with its evidence', () => {
    const m = settleMilestones({ signals: [{ index: 3, status: 'reached', evidence: '写完第一章初稿', next: '' }], warnings: [] }, SIGNALS, RISKS, RECORDS);
    expect(m.signals[2]).toEqual({ signal: SIGNALS[2], status: 'reached', evidence: '写完第一章初稿', next: '' });
  });

  it('a reached verdict with an invented quote becomes no_record and its evidence is cleared', () => {
    const m = settleMilestones({ signals: [{ index: 1, status: 'reached', evidence: '这个月每天都坚持跑步，一次都没有落下', next: '' }], warnings: [] }, SIGNALS, RISKS, RECORDS);
    expect(m.signals[0]!.status).toBe('no_record');
    expect(m.signals[0]!.evidence).toBe('');
  });

  it('a real fragment at the end of an invented sentence does not make the verdict stand', () => {
    const invented = '我这个月每天早上五点起床，坚持做了很长时间的力量训练，身体状态好了很多，最后跑步三次';
    const m = settleMilestones({ signals: [{ index: 1, status: 'reached', evidence: invented, next: '' }], warnings: [] }, SIGNALS, RISKS, RECORDS);
    expect(m.signals[0]!.status).toBe('no_record');
    expect(m.signals[0]!.evidence).toBe('');
  });

  it('a behind verdict with a real quote stays behind, with its next step', () => {
    const m = settleMilestones({ signals: [{ index: 1, status: 'behind', evidence: '每周跑步三次', next: '本周先跑两次' }], warnings: [] }, SIGNALS, RISKS, RECORDS);
    expect(m.signals[0]).toEqual({ signal: SIGNALS[0], status: 'behind', evidence: '每周跑步三次', next: '本周先跑两次' });
  });

  it('a signal with no entry in the model reply is no_record', () => {
    const m = settleMilestones({ signals: [{ index: 1, status: 'behind', evidence: '每周跑步三次', next: '' }], warnings: [] }, SIGNALS, RISKS, RECORDS);
    expect(m.signals.map((s) => s.status)).toEqual(['behind', 'no_record', 'no_record']);
    expect(m.signals[1]!.evidence).toBe('');
  });

  it('indexes out of range are ignored, and for a duplicated index the first valid entry wins', () => {
    const m = settleMilestones({ signals: [
      { index: 0, status: 'reached', evidence: '写完第一章初稿', next: '' },
      { index: 4, status: 'reached', evidence: '写完第一章初稿', next: '' },
      { index: 1, status: 'reached', evidence: '写完第一章初稿', next: '' },
      { index: 1, status: 'behind', evidence: '每周跑步三次', next: '' },
    ], warnings: [] }, SIGNALS, RISKS, RECORDS);
    expect(m.signals).toHaveLength(3);
    expect(m.signals[0]!.status).toBe('reached');
    expect(m.signals[0]!.evidence).toBe('写完第一章初稿');
    expect(m.signals[1]!.status).toBe('no_record');
    expect(m.signals[2]!.status).toBe('no_record');
  });

  it('a duplicated index keeps the first entry when it is valid', () => {
    const m = settleMilestones({ signals: [
      { index: 1, status: 'behind', evidence: '每周跑步三次', next: '先跑两次' },
      { index: 1, status: 'reached', evidence: '每周跑步三次', next: '' },
    ] }, SIGNALS, RISKS, RECORDS);
    expect(m.signals[0]).toMatchObject({ status: 'behind', next: '先跑两次' });
  });

  it('the returned signal texts are the plan\'s own, in order, never the model\'s wording', () => {
    const m = settleMilestones({ signals: [
      { index: 2, status: 'behind', evidence: '存款超过两万', next: '' },
      { index: 1, status: 'behind', evidence: '每周跑步三次', next: '' },
    ], signal: 'invented wording' }, SIGNALS, RISKS, RECORDS);
    expect(m.signals.map((s) => s.signal)).toEqual(SIGNALS);
  });

  it('warnings are kept only with a known risk index and a real quote, each at most once', () => {
    const m = settleMilestones({ signals: [], warnings: [
      { index: 1, evidence: '每周跑步三次' },
      { index: 1, evidence: '每周跑步三次' },
      { index: 2, evidence: '这个月每天都在省钱，账户从来没有低过五千元' },
      { index: 3, evidence: '每周跑步三次' },
      { index: 2, evidence: '已经存了两千元' },
    ] }, SIGNALS, RISKS, RECORDS);
    expect(m.warnings).toHaveLength(2);
    expect(m.warnings.map((w) => w.risk)).toEqual([RISKS[0]!.risk, RISKS[1]!.risk]);
    expect(m.warnings[0]!.evidence).toBe('每周跑步三次');
    expect(m.warnings[1]!.evidence).toBe('已经存了两千元');
  });

  it.each([
    ['null', null],
    ['a string', 'signals: []'],
    ['an array', [{ index: 1, status: 'reached', evidence: '写完第一章初稿' }]],
  ])('a raw reply of %s gives no_record for every signal and no warnings', (_label, raw) => {
    const m = settleMilestones(raw, SIGNALS, RISKS, RECORDS);
    expect(m.signals.map((s) => s.status)).toEqual(['no_record', 'no_record', 'no_record']);
    expect(m.signals.every((s) => s.evidence === '')).toBe(true);
    expect(m.warnings).toEqual([]);
  });
});

describe('milestonesMarkdown', () => {
  it('labels each signal 达到 / 落后 / 没有记录, quotes the evidence, and counts the signals with no record', () => {
    const m = settleMilestones({ signals: [
      { index: 3, status: 'reached', evidence: '写完第一章初稿', next: '' },
      { index: 1, status: 'behind', evidence: '每周跑步三次', next: '本周先跑两次' },
    ], warnings: [] }, SIGNALS, RISKS, RECORDS);
    const md = milestonesMarkdown('三个月后的自己', m);
    expect(md).toContain('达到');
    expect(md).toContain('落后');
    expect(md).toContain('没有记录');
    expect(md).toContain('依据：「写完第一章初稿」');
    expect(md).toContain('这个月：本周先跑两次');
    expect(md).toContain('1 个信号在记录里看不出来');
  });

  it('shows the warnings with the response when there are any', () => {
    const m = settleMilestones({ signals: [], warnings: [{ index: 1, evidence: '每周跑步三次' }] }, SIGNALS, RISKS, RECORDS);
    const md = milestonesMarkdown('三个月后的自己', m);
    expect(md).toContain('已经出现的风险信号');
    expect(md).toContain('工作忙到没有时间运动：「每周跑步三次」。应对：把跑步排进日程，每次二十分钟');
  });

  it('says the map has no signals when the list is empty', () => {
    const md = milestonesMarkdown('一张没有信号的地图', { signals: [], warnings: [] });
    expect(md).toContain('这张地图没有写「怎么知道走对了」。');
  });
});

describe('checkMilestones with a stub AI', () => {
  it('with no signals it returns without calling the model', async () => {
    const generate = vi.fn();
    const out = await checkMilestones({ generate } as any, { goal: '目标', signals: [], risks: RISKS, records: RECORDS, feature: 'test' });
    expect(out).toEqual({ signals: [], warnings: [] });
    expect(generate).not.toHaveBeenCalled();
  });

  it('the prompt lists S1 and R1 and the records, and the call uses lens none', async () => {
    const generate = vi.fn(async () => wrap({ signals: [], warnings: [] }));
    await checkMilestones({ generate } as any, { goal: '三个月后的自己', signals: SIGNALS, risks: RISKS, records: RECORDS, feature: 'test' });
    expect(generate).toHaveBeenCalledTimes(1);
    const req = (generate.mock.calls[0] as any[])[0];
    expect(req.lens).toBe('none');
    expect(req.prompt).toContain('S1. 每周跑步三次');
    expect(req.prompt).toContain('S3. 写完第一章初稿');
    expect(req.prompt).toContain('R1. 工作忙到没有时间运动');
    expect(req.prompt).toContain('R2. 开销失控');
    expect(req.prompt).toContain(RECORDS);
  });
});

// ---------- Part C: the flow, on an isolated database ----------

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_milestones' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
afterEach(() => { vi.restoreAllMocks(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

async function lifeMap(title: string, life: Record<string, unknown> | null) {
  const meta = life === null ? {} : { life };
  const res = await t.db.query("INSERT INTO maps(kind,title,description,meta) VALUES ('life',$1,'',$2) RETURNING id", [title, JSON.stringify(meta)]);
  return res.rows[0].id as string;
}

/** The verdict stub: answers the milestone schema with whatever the test set, and records the prompts it got. */
function stubVerdict(verdict: unknown) {
  return vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (opts: any) => {
    const isMilestone = 'signals' in (opts.schema?.properties ?? {}) && 'warnings' in (opts.schema?.properties ?? {});
    if (isMilestone) return wrap(structuredClone(verdict)) as any;
    return wrap({}) as any;
  }) as any;
}

async function runTemplate(input: Record<string, unknown>) {
  const wf = await t.call('POST', '/api/workflows', { templateId: 'life-milestones' });
  expect(wf.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input });
  if (started.status !== 200) return { workflowId: wf.body.id as string, started, run: null as any };
  const run = await waitForRun(t, started.body.runId, 30000);
  return { workflowId: wf.body.id as string, started, run };
}

async function inboxFor(workflowId: string) {
  const res = await t.call('GET', '/api/inbox');
  expect(res.status).toBe(200);
  return (res.body.items as any[]).filter((i) => i.workflowId === workflowId);
}

describe('life-milestones flow', () => {
  it('a life map with two finished to-dos and a note produces an inbox item, a prompt with the records, and the verdicts as written', async () => {
    const mapId = await lifeMap('三个月后的自己', { signals: SIGNALS, risks: RISKS });
    await t.db.query("INSERT INTO tasks(title,status,completed_at,kind,map_id) VALUES ('写完第一章初稿','done',now() - interval '3 days','todo',$1)", [mapId]);
    await t.db.query("INSERT INTO tasks(title,status,completed_at,kind,map_id) VALUES ('买一双跑鞋','done',now() - interval '2 days','todo',$1)", [mapId]);
    await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'note','周记','这周只跑了一次步，存款还没到两万',$2)", [addDays(today(), -1), JSON.stringify({})]);

    const spy = stubVerdict({
      signals: [
        { index: 1, status: 'reached', evidence: '买一双跑鞋', next: '' },
        { index: 2, status: 'reached', evidence: '每周健身十次，从不间断', next: '' },
        { index: 3, status: 'behind', evidence: '这周只跑了一次步', next: '这周补跑两次' },
      ],
      warnings: [],
    });

    const { workflowId, run, started } = await runTemplate({ map: mapId });
    expect(started.status).toBe(200);
    expect(run.status).toBe('succeeded');

    const prompt = (spy.mock.calls.map((c) => (c[0] as any).prompt).find((p: string) => p.includes('S1.')) ?? '') as string;
    expect(prompt).toContain('写完第一章初稿');
    expect(prompt).toContain('买一双跑鞋');
    expect(prompt).toContain('这周只跑了一次步');

    const step = run.steps.find((s: any) => s.nodeId === 'check');
    expect(step.status).toBe('succeeded');
    expect(step.output.data.signals.map((s: any) => s.status)).toEqual(['reached', 'no_record', 'behind']);
    expect(step.output.data.signals[0].evidence).toBe('买一双跑鞋');

    const items = await inboxFor(workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].body).toContain('达到');
    expect(items[0].body).toContain('没有记录');
    expect(items[0].body).toContain('落后');
  }, 60_000);

  it('a stubbed verdict quoting a to-do title is kept as 达到; one quoting text not in the records becomes 没有记录', async () => {
    const mapId = await lifeMap('另一张地图', { signals: SIGNALS.slice(0, 2), risks: [] });
    await t.db.query("INSERT INTO tasks(title,status,completed_at,kind,map_id) VALUES ('写完第一章初稿','done',now() - interval '1 day','todo',$1)", [mapId]);
    stubVerdict({
      signals: [
        { index: 1, status: 'reached', evidence: '写完第一章初稿', next: '' },
        { index: 2, status: 'reached', evidence: '每天跑步十公里，风雨无阻', next: '' },
      ],
      warnings: [],
    });
    const { run } = await runTemplate({ map: mapId });
    expect(run.status).toBe('succeeded');
    const data = run.steps.find((s: any) => s.nodeId === 'check').output.data;
    expect(data.signals[0].status).toBe('reached');
    expect(data.signals[1].status).toBe('no_record');
  }, 60_000);

  it('a to-do finished 40 days ago is not in the prompt', async () => {
    const mapId = await lifeMap('旧任务地图', { signals: SIGNALS, risks: [] });
    await t.db.query("INSERT INTO tasks(title,status,completed_at,kind,map_id) VALUES ('四十天前完成的旧任务零零', 'done', now() - interval '40 days','todo',$1)", [mapId]);
    const spy = stubVerdict({ signals: [], warnings: [] });
    const { run } = await runTemplate({ map: mapId });
    expect(run.status).toBe('succeeded');
    const prompt = (spy.mock.calls[0] as any)[0].prompt as string;
    expect(prompt).not.toContain('四十天前完成的旧任务零零');
  }, 60_000);

  it('a map without signals fails the step with the 怎么知道走对了 message and makes no model call', async () => {
    const mapId = await lifeMap('没有信号的地图', { signals: [], risks: [] });
    const spy = stubVerdict({ signals: [], warnings: [] });
    const { run } = await runTemplate({ map: mapId });
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('怎么知道走对了');
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('with no map selected the template is refused for the missing input, and a node with an empty map id fails with a clear error', async () => {
    const spy = stubVerdict({ signals: [], warnings: [] });
    const { started } = await runTemplate({});
    expect(started.status).toBe(400);
    expect(String(started.body?.error?.message ?? started.body?.error ?? '')).toContain('哪张人生规划地图');

    const created = await t.call('POST', '/api/workflows', {
      name: '里程碑未选地图',
      graph: { nodes: [N('trigger', 'trigger', {}, { name: '开始' }), N('check', 'milestone_check', { mapId: '' }, { name: '里程碑对照' })], edges: [E('trigger', 'check')] },
    });
    expect(created.status).toBe(200);
    const started2 = await t.call('POST', `/api/workflows/${created.body.id}/run`, {});
    expect(started2.status).toBe(200);
    const run = await waitForRun(t, started2.body.runId);
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('还没有选择要对照的人生规划地图');
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);
});

// ---------- Part D: the suggestion rule ----------

describe('life-milestones suggestion', () => {
  const apps: TestApp[] = [];
  afterAll(async () => { for (const a of apps.splice(0)) await a.close(); });

  async function freshApp(prefix: string) {
    const a = await setupTestApp({ prefix });
    apps.push(a);
    return a;
  }

  it('one life map with signals is suggested with a reason containing 1', async () => {
    const a = await freshApp('sunos_test_milestones_sugg');
    await a.db.query("INSERT INTO maps(kind,title,description,meta) VALUES ('life','三年规划','',$1)", [JSON.stringify({ life: { signals: SIGNALS, risks: [] } })]);
    const res = await a.call('GET', '/api/workflows/suggestions');
    expect(res.status).toBe(200);
    const s = res.body.items.find((x: any) => x.templateId === 'life-milestones');
    expect(s).toBeDefined();
    expect(s.reason).toContain('1');
  }, 60_000);

  it('a life map without signals does not count', async () => {
    const a = await freshApp('sunos_test_milestones_sugg2');
    await a.db.query("INSERT INTO maps(kind,title,description,meta) VALUES ('life','没有信号的规划','',$1)", [JSON.stringify({ life: { signals: [], risks: [] } })]);
    const res = await a.call('GET', '/api/workflows/suggestions');
    expect(res.status).toBe(200);
    expect(res.body.items.map((x: any) => x.templateId)).not.toContain('life-milestones');
  }, 60_000);
});

describe('checkMilestones quotes only what the model was shown (found by the test agent, 2026-11-17)', () => {
  it('a quote from records beyond the 8000 characters sent to the model does not count', async () => {
    const { checkMilestones } = await import('../../apps/server/src/thinking/milestones.js');
    const hidden = '这句话只在第八千个字之后才出现，模型看不到它';
    const records = `${'记录。'.repeat(3000)}\n${hidden}`;
    const ai = { generate: async () => ({ json: { signals: [{ index: 1, status: 'reached', evidence: hidden, next: '' }], warnings: [] }, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 } }) } as any;
    const r = await checkMilestones(ai, { goal: '目标', signals: ['信号一'], risks: [], records, feature: 'workflows' });
    expect(r.signals[0].status).toBe('no_record');
  });
});
