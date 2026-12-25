import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { rows } from '../../apps/server/src/db.js';
import { moneyMonth, staleMaps, valueWeek, type DoneTask, type MoneyEntry } from '../../apps/server/src/workflows/insights.js';
import { chooseSuggestions } from '../../apps/server/src/workflows/suggest.js';
import { templates } from '../../apps/server/src/workflows/templates.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// Flows that compute their answer by code (复利周报, 每月钱的体检, 过期结论提醒), the three flows that call the model
// (每周学习计划, 盲区扫描, 非对称机会雷达 / 检验一个流行说法) and the flow suggestions. Part A is pure; Part B runs
// templates on an isolated database with the model stubbed by vi.spyOn. No real model call is made.

const PREFIX = 'sunos_test_flows_more';
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const modelRef = { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: modelRef, durationMs: 1 });
const textCall = (text: string) => ({ text, json: null, usage, model: modelRef, durationMs: 1 });

const LEARN = {
  tasks: [
    { title: '学 概念甲：做出一个小工具', dueInDays: 1 },
    { title: '学 概念乙：做出一个小工具', dueInDays: 3 },
    { title: '学 概念丙：做出一个小工具', dueInDays: 5 },
  ],
  why: '先学别的概念依赖的基础',
};

// ---------------------------------------------------------------------------
// Part A: pure functions
// ---------------------------------------------------------------------------

const NOW = new Date('2026-11-17T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

describe('valueWeek', () => {
  it('no finished tasks gives count 0 and says so', () => {
    const out = valueWeek([], NOW);
    expect(out.count).toBe(0);
    expect(out.items[0].total).toBe(0);
    expect(out.text).toBe('这一周没有完成的待办。');
  });

  it('splits tasks over 14 days into this week and last week, and classifies each', () => {
    const done: DoneTask[] = [
      { title: '写文章', map_id: 'm1', kind: 'todo', meta: {}, completed_at: ago(1) }, // compound: map-linked
      { title: '跑步', map_id: null, kind: 'habit', meta: {}, completed_at: ago(2) }, // compound: habit
      { title: '刷视频', map_id: null, kind: 'todo', meta: { value: 'consume' }, completed_at: ago(3) }, // consume
      { title: '打杂', map_id: null, kind: 'todo', meta: {}, completed_at: ago(4) }, // unclassified
      { title: '换滤芯', map_id: null, kind: 'todo', meta: { value: 'maintain' }, completed_at: ago(5) }, // maintain
      { title: '上周的文章', map_id: 'm1', kind: 'todo', meta: {}, completed_at: ago(10) },
      { title: '上周刷视频', map_id: null, kind: 'todo', meta: { value: 'consume' }, completed_at: ago(12) },
    ];
    const out = valueWeek(done, NOW);
    expect(out.count).toBe(1);
    expect(out.items[0].total).toBe(5);
    expect(out.items[0].counts).toEqual({ compound: 2, maintain: 1, consume: 1, unclassified: 1 });
    expect(out.items[0].previous).toEqual({ total: 2, compound: 1 });
    expect(out.items[0].unclassified).toEqual(['打杂']);
    expect(out.items[0].consume).toEqual(['刷视频']);
    expect(out.text).toContain('这一周完成 5 件：复利 2（40%），维护 1，消耗 1，未分类 1。');
    expect(out.text).toContain('上一周完成 2 件，复利 1（50%）。');
    expect(out.text).toContain('消耗类：刷视频');
    expect(out.text).toContain('还没分类的（在待办的「更多」里可以标）：打杂');
    // Consume (1) is not above compound (2), so the warning is absent.
    expect(out.text).not.toContain('消耗多于复利');
  });

  it('warns when consume is above compound and lists the consume titles', () => {
    const done: DoneTask[] = [
      { title: '刷短视频', map_id: null, kind: 'todo', meta: { value: 'consume' }, completed_at: ago(1) },
      { title: '刷新闻', map_id: null, kind: 'todo', meta: { value: 'consume' }, completed_at: ago(2) },
      { title: '写代码', map_id: 'm1', kind: 'todo', meta: {}, completed_at: ago(3) },
    ];
    const out = valueWeek(done, NOW);
    expect(out.text).toContain('消耗多于复利');
    expect(out.text).toContain('刷短视频、刷新闻');
  });

  it('omits previous-week numbers when there were no tasks then', () => {
    const out = valueWeek([{ title: '写代码', map_id: 'm1', kind: 'todo', meta: {}, completed_at: ago(1) }], NOW);
    expect(out.items[0].previous).toEqual({ total: 0, compound: 0 });
    expect(out.text).not.toContain('上一周');
  });
});

describe('moneyMonth', () => {
  // today 2026-11-17: the last 30 days start 2026-10-19 (inclusive); 2026-10-18 is the day before that window.
  const TODAY = '2026-11-17';
  const entry = (entry_date: string, data: Record<string, unknown> | null): MoneyEntry => ({ entry_date, data });

  it('no records at all gives count 0', () => {
    const out = moneyMonth([], TODAY);
    expect(out.count).toBe(0);
    expect(out.items[0].keepRate).toBeNull();
    expect(out.text).toBe('最近两个月没有记账。');
  });

  it('splits at the boundary day (today-29 is recent, today-30 is before), sums the directions and computes keepRate', () => {
    const out = moneyMonth([
      entry('2026-10-19', { amount: 100, direction: 'spend', category: '餐饮' }), // boundary day, recent
      entry('2026-10-18', { amount: 50, direction: 'spend', category: '餐饮' }), // day before, previous period
      entry('2026-11-17', { amount: 200, direction: 'save' }),
      entry('2026-10-18', { amount: 300, direction: 'invest' }),
      entry('2026-11-01', { amount: 500, direction: 'spend', category: '交通' }),
      entry('2026-11-02', { amount: 40, direction: 'spend' }), // no category -> 未分类
      entry('2026-10-05', { amount: 300, direction: 'spend', category: '房租' }),
    ], TODAY);
    const v = out.items[0];
    // income added to the totals on 2026-11-17 (it was miscounted as invalid); none in this fixture.
    expect(v.now).toEqual({ spend: 640, save: 200, invest: 0, income: 0 });
    expect(v.before).toEqual({ spend: 350, save: 0, invest: 300, income: 0 });
    expect(v.keepRate).toBe(24); // 200 / 840
    expect(out.count).toBe(1);
    expect(out.text).toContain('最近 30 天：花掉 640 元，攒下 200 元，定投 0 元；留下来的钱占 24%');
    expect(out.text).toContain('再往前 30 天：花掉 350 元，攒下 0 元，定投 300 元。');
  });

  it('compares categories with the rising one first and mentions only the rising ones', () => {
    const out = moneyMonth([
      entry('2026-11-01', { amount: 500, direction: 'spend', category: '交通' }),
      entry('2026-10-19', { amount: 100, direction: 'spend', category: '餐饮' }),
      entry('2026-10-18', { amount: 50, direction: 'spend', category: '餐饮' }),
      entry('2026-10-05', { amount: 300, direction: 'spend', category: '房租' }),
      entry('2026-11-02', { amount: 40, direction: 'spend' }),
    ], TODAY);
    const changes = out.items[0].changes;
    expect(changes[0]).toEqual({ category: '交通', now: 500, before: 0, change: 500 });
    expect(changes.map((c) => c.category)).toEqual(['交通', '餐饮', '未分类', '房租']);
    expect(changes.find((c) => c.category === '房租')?.change).toBe(-300);
    expect(out.text).toContain('「交通」比上个月多花 500 元（0 → 500）');
    expect(out.text).toContain('「餐饮」比上个月多花 50 元');
    expect(out.text).toContain('「未分类」比上个月多花 40 元');
    expect(out.text).not.toContain('房租');
  });

  it('counts invalid records (zero, negative, text, missing amount, unknown direction) and leaves them out', () => {
    const out = moneyMonth([
      entry('2026-11-10', { amount: 100, direction: 'save' }),
      entry('2026-11-10', { amount: 0, direction: 'spend' }),
      entry('2026-11-10', { amount: -5, direction: 'spend' }),
      entry('2026-11-10', { amount: 'abc', direction: 'spend' }),
      entry('2026-11-10', { direction: 'spend' }),
      entry('2026-11-10', { amount: 10, direction: 'gamble' }),
      entry('2026-11-10', null),
    ], TODAY);
    expect(out.items[0].invalid).toBe(6);
    expect(out.items[0].now).toEqual({ spend: 0, save: 100, invest: 0, income: 0 });
    expect(out.items[0].keepRate).toBe(100);
    expect(out.text).toContain('6 条记录金额或方向无效，没有计入。');
  });

  it('a month with only invalid records has no keepRate and is treated as no bookkeeping', () => {
    const out = moneyMonth([entry('2026-11-10', { amount: 0, direction: 'spend' })], TODAY);
    expect(out.items[0].keepRate).toBeNull();
    expect(out.count).toBe(0);
  });
});

describe('staleMaps', () => {
  const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
  const map = (id: string, title: string, kind: string, meta: Record<string, any>, age: number) => ({ id, title, kind, meta, created_at: daysAgo(age) });

  it('lists a decision map past 90 days, not a learning map at 120 days, lists a learning map past a year, never a mind map', () => {
    const out = staleMaps([
      map('d1', '决定换城市', 'knowledge', { atlas: { intent: 'decide' } }, 120),
      map('l120', '学习 Rust', 'knowledge', {}, 120),
      map('l400', '学习 Go', 'knowledge', {}, 400),
      map('m1', '发散想法', 'mind', {}, 400),
    ], NOW);
    expect(out.count).toBe(2);
    expect(out.items.map((i) => i.id)).toEqual(['l400', 'd1']); // sorted by how far past the limit (35 days vs 30)
    expect(out.items[0]).toMatchObject({ ageDays: 400, limitDays: 365 });
    expect(out.items[1]).toMatchObject({ ageDays: 120, limitDays: 90 });
  });

  it('the text carries a /maps/<id> link for each stale map', () => {
    const out = staleMaps([map('d1', '决定换城市', 'knowledge', { atlas: { intent: 'decide' } }, 120)], NOW);
    expect(out.text).toContain('[决定换城市](/maps/d1)');
    expect(out.text).toContain('结论已经 120 天（超过 90 天）');
  });

  it('empty input gives count 0', () => {
    const out = staleMaps([], NOW);
    expect(out.count).toBe(0);
    expect(out.text).toBe('没有过期的地图结论。');
  });
});

describe('chooseSuggestions', () => {
  const ZERO = {
    existing: new Set<string>(), openBeliefs: 0, dueBeliefs: 0, healthDays: 0, brokenRules: 0, doneWeek: 0,
    moneyMonth: 0, staleMaps: 0, knowledgeMaps: 0, decisionMaps: 0, stalled: 0,
  };
  const facts = (over: Partial<typeof ZERO> = {}) => ({ ...ZERO, existing: new Set<string>(), ...over });
  const ids = (list: { templateId: string }[]) => list.map((s) => s.templateId);

  it('with every count at zero it suggests nothing', () => {
    expect(chooseSuggestions(facts(), 20)).toEqual([]);
  });

  // Each rule fires at its threshold and not one below it.
  it.each([
    ['body-signal-alert', { healthDays: 14 }, { healthDays: 13 }],
    ['beliefs-recheck', { openBeliefs: 2 }, { openBeliefs: 1 }],
    ['beliefs-recheck', { dueBeliefs: 1 }, { openBeliefs: 1 }],
    ['beliefs-evidence', { openBeliefs: 2 }, { openBeliefs: 1 }],
    ['rules-review', { brokenRules: 1 }, { brokenRules: 0 }],
    ['compound-weekly', { doneWeek: 5 }, { doneWeek: 4 }],
    ['money-monthly', { moneyMonth: 5 }, { moneyMonth: 4 }],
    ['stale-maps-monthly', { staleMaps: 1 }, { staleMaps: 0, decisionMaps: 1 }],
    ['stale-maps-monthly', { decisionMaps: 2 }, { decisionMaps: 1 }],
    ['weekly-learning-plan', { knowledgeMaps: 1 }, { knowledgeMaps: 0 }],
    ['weekly-review', { stalled: 3 }, { stalled: 2 }],
    ['blindspot-scan', { openBeliefs: 3 }, { openBeliefs: 2 }],
  ] as const)('%s fires at %j and not at %j', (id, on, off) => {
    expect(ids(chooseSuggestions(facts(on as any), 20))).toContain(id);
    expect(ids(chooseSuggestions(facts(off as any), 20))).not.toContain(id);
  });

  it('every reason contains the number it is based on', () => {
    const all = facts({ healthDays: 17, openBeliefs: 4, dueBeliefs: 0, brokenRules: 2, doneWeek: 6, moneyMonth: 7, staleMaps: 3, knowledgeMaps: 5, stalled: 8 });
    const expected: Record<string, number> = {
      'body-signal-alert': 17, 'beliefs-recheck': 4, 'beliefs-evidence': 4, 'rules-review': 2, 'compound-weekly': 6,
      'money-monthly': 7, 'stale-maps-monthly': 3, 'weekly-learning-plan': 5, 'weekly-review': 8, 'blindspot-scan': 4,
    };
    const out = chooseSuggestions(all, 20);
    expect(out.length).toBe(Object.keys(expected).length);
    for (const s of out) expect(s.reason).toContain(String(expected[s.templateId]));
  });

  it('order follows the rule list, and limit is respected', () => {
    const all = facts({ healthDays: 17, openBeliefs: 4, brokenRules: 2, doneWeek: 6, moneyMonth: 7, staleMaps: 3, knowledgeMaps: 5, stalled: 8 });
    expect(ids(chooseSuggestions(all, 20))).toEqual([
      'body-signal-alert', 'beliefs-recheck', 'beliefs-evidence', 'rules-review', 'compound-weekly',
      'money-monthly', 'stale-maps-monthly', 'weekly-learning-plan', 'weekly-review', 'blindspot-scan',
    ]);
    expect(ids(chooseSuggestions(all, 3))).toEqual(['body-signal-alert', 'beliefs-recheck', 'beliefs-evidence']);
    expect(chooseSuggestions(all)).toHaveLength(4);
  });

  it('a template already created from is never suggested again', () => {
    const all = facts({ existing: new Set(['beliefs-recheck', 'rules-review']), healthDays: 17, openBeliefs: 4, brokenRules: 2 });
    const got = ids(chooseSuggestions(all, 20));
    expect(got).not.toContain('beliefs-recheck');
    expect(got).not.toContain('rules-review');
    expect(got).toContain('beliefs-evidence');
  });

  it('needsInput is true for weekly-learning-plan (required map) and false for body-signal-alert', () => {
    const all = chooseSuggestions(facts({ healthDays: 17, knowledgeMaps: 1 }), 20);
    expect(all.find((s) => s.templateId === 'weekly-learning-plan')?.needsInput).toBe(true);
    expect(all.find((s) => s.templateId === 'body-signal-alert')?.needsInput).toBe(false);
  });

  it('scheduled follows the template trigger type', () => {
    const all = chooseSuggestions(facts({ healthDays: 17, doneWeek: 5, knowledgeMaps: 1, stalled: 3, openBeliefs: 3 }), 20);
    expect(all.length).toBeGreaterThan(0);
    for (const s of all) {
      const tpl = templates.find((x) => x.id === s.templateId);
      expect(tpl).toBeDefined();
      expect(s.scheduled).toBe(tpl!.trigger.type === 'schedule');
    }
    expect(all.find((s) => s.templateId === 'weekly-learning-plan')?.scheduled).toBe(true);
    expect(all.find((s) => s.templateId === 'compound-weekly')?.scheduled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Part B: templates on an isolated database
// ---------------------------------------------------------------------------

const apps: TestApp[] = [];
async function freshApp(): Promise<TestApp> {
  const t = await setupTestApp({ prefix: PREFIX });
  apps.push(t);
  return t;
}
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  vi.restoreAllMocks();
  for (const t of apps.splice(0)) await t.close();
});

/** Model stub: research (has `report`) and plan (has `tasks`) answer with fixed JSON; anything else gets text. */
function stub(t: TestApp) {
  const calls: any[] = [];
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    calls.push(req);
    const props = req.schema?.properties ?? {};
    if ('report' in props) return wrap({ report: '测试研究报告：样本内的结论如下。[1]', sources: [] }) as any;
    if ('tasks' in props) return wrap(structuredClone(LEARN)) as any;
    return textCall('测试输出') as any;
  });
  return { spy, calls };
}

/** Creates a built-in template as the flows page does, runs it once with the given input, and waits for the run. */
async function runTemplate(t: TestApp, templateId: string, input: Record<string, unknown> = {}) {
  const wf = await t.call('POST', '/api/workflows', { templateId });
  expect(wf.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input });
  if (started.status !== 200) return { workflowId: wf.body.id as string, started, run: null as any };
  const run = await waitForRun(t, started.body.runId, 30000);
  return { workflowId: wf.body.id as string, started, run };
}

async function inboxFor(t: TestApp, workflowId: string) {
  const res = await t.call('GET', '/api/inbox');
  expect(res.status).toBe(200);
  return (res.body.items as any[]).filter((i) => i.workflowId === workflowId);
}

async function makeMap(t: TestApp, title: string, kind = 'knowledge') {
  const res = await t.call('POST', '/api/maps', { kind, title, description: '' });
  expect(res.status).toBeLessThan(300);
  return (res.body.id ?? res.body.map?.id) as string;
}

async function seedMoney(t: TestApp, day: string, data: Record<string, unknown>) {
  await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'money','','',$2)", [day, JSON.stringify(data)]);
}

async function seedDone(t: TestApp, title: string, kind: string, meta: Record<string, unknown> = {}) {
  await t.db.query("INSERT INTO tasks(title,status,completed_at,kind,meta) VALUES ($1,'done',now(),$2,$3)", [title, kind, JSON.stringify(meta)]);
}

describe('no-model templates: compound-weekly, money-monthly, stale-maps-monthly', () => {
  it('compound-weekly: with no finished work it finishes, sends no inbox item and calls no model', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const { workflowId, run } = await runTemplate(t, 'compound-weekly');
    expect(run.status).toBe('succeeded');
    expect(await inboxFor(t, workflowId)).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('compound-weekly: with finished work it sends one inbox item with the computed text and calls no model', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    await seedDone(t, '跑步', 'habit');
    await seedDone(t, '刷短视频', 'todo', { value: 'consume' });
    const { workflowId, run } = await runTemplate(t, 'compound-weekly');
    expect(run.status).toBe('succeeded');
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].body).toContain('这一周完成 2 件：复利 1（50%），维护 0，消耗 1，未分类 0。');
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('money-monthly: with no bookkeeping it finishes, sends nothing and calls no model', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const { workflowId, run } = await runTemplate(t, 'money-monthly');
    expect(run.status).toBe('succeeded');
    expect(await inboxFor(t, workflowId)).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('money-monthly: with records it sends one inbox item with the totals and the rising category, and calls no model', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    await seedMoney(t, addDays(today(), -1), { amount: 300, direction: 'spend', category: '餐饮' });
    await seedMoney(t, addDays(today(), -2), { amount: 100, direction: 'save' });
    await seedMoney(t, addDays(today(), -40), { amount: 200, direction: 'spend', category: '餐饮' });
    const { workflowId, run } = await runTemplate(t, 'money-monthly');
    expect(run.status).toBe('succeeded');
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].body).toContain('最近 30 天：花掉 300 元，攒下 100 元，定投 0 元；留下来的钱占 25%');
    expect(items[0].body).toContain('「餐饮」比上个月多花 100 元（200 → 300）');
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('stale-maps-monthly: with no maps it finishes, sends nothing and calls no model', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const { workflowId, run } = await runTemplate(t, 'stale-maps-monthly');
    expect(run.status).toBe('succeeded');
    expect(await inboxFor(t, workflowId)).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('stale-maps-monthly: a decision map created 120 days ago is listed with a link; a learning map of the same age is not; no model call', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const decide = await t.db.query("INSERT INTO maps(kind,title,description,meta,created_at) VALUES ('knowledge','决定是否换城市','',$1,now() - interval '120 days') RETURNING id", [JSON.stringify({ atlas: { intent: 'decide' } })]);
    const decideId = decide.rows[0].id as string;
    await t.db.query("INSERT INTO maps(kind,title,description,meta,created_at) VALUES ('knowledge','学习 Rust','','{}',now() - interval '120 days')");
    const { workflowId, run } = await runTemplate(t, 'stale-maps-monthly');
    expect(run.status).toBe('succeeded');
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('1 张地图的结论过期了');
    expect(items[0].body).toContain(`/maps/${decideId}`);
    expect(items[0].body).toContain('结论已经 120 天');
    expect(items[0].body).not.toContain('学习 Rust');
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);
});

describe('weekly-learning-plan', () => {
  it('with 4 unlearned concept nodes and a stub returning 3 tasks, creates 3 tasks and one inbox item', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const mapId = await makeMap(t, '测试学习地图');
    const tree = await t.call('GET', `/api/maps/${mapId}`);
    const root = (tree.body.nodes as any[]).find((n) => n.parentId == null) ?? tree.body.nodes[0];
    for (const title of ['概念一', '概念二', '概念三', '概念四']) {
      const res = await t.call('POST', `/api/maps/${mapId}/nodes`, { parentId: root.id, title, kind: 'concept' });
      expect(res.status).toBeLessThan(300);
    }
    const { workflowId, run } = await runTemplate(t, 'weekly-learning-plan', { map: mapId });
    expect(run.status).toBe('succeeded');
    expect(spy).toHaveBeenCalledTimes(1);
    const created = await rows<{ title: string }>(t.db, "SELECT title FROM tasks WHERE title LIKE '学 %' ORDER BY title");
    expect(created.map((r) => r.title).sort()).toEqual(LEARN.tasks.map((x) => x.title).sort());
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].body).toContain('已加入 3 个待办');
  }, 60_000);

  it('with every concept done it creates nothing and calls no model', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const mapId = await makeMap(t, '已学完的地图');
    const tree = await t.call('GET', `/api/maps/${mapId}`);
    const root = (tree.body.nodes as any[]).find((n) => n.parentId == null) ?? tree.body.nodes[0];
    for (const title of ['概念一', '概念二']) await t.call('POST', `/api/maps/${mapId}/nodes`, { parentId: root.id, title, kind: 'concept' });
    await t.db.query("UPDATE map_nodes SET status='done' WHERE map_id=$1 AND kind='concept'", [mapId]);
    const { workflowId, run } = await runTemplate(t, 'weekly-learning-plan', { map: mapId });
    expect(run.status).toBe('succeeded');
    expect(spy).not.toHaveBeenCalled();
    expect(await rows(t.db, "SELECT id FROM tasks WHERE title LIKE '学 %'")).toHaveLength(0);
    expect(await inboxFor(t, workflowId)).toHaveLength(0);
  }, 60_000);
});

describe('blindspot-scan', () => {
  it('with no open beliefs it makes no model call', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const { run } = await runTemplate(t, 'blindspot-scan');
    expect(run.status).toBe('succeeded');
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('with open beliefs the prompt contains the belief statements and the maps text', async () => {
    const t = await freshApp();
    const { calls } = stub(t);
    const b1 = await t.call('POST', '/api/beliefs', { statement: '下半年广告预算会增加', confidence: '中' });
    const b2 = await t.call('POST', '/api/beliefs', { statement: '竞争对手不会降价', confidence: '高' });
    expect(b1.status).toBe(201);
    expect(b2.status).toBe(201);
    await makeMap(t, '测试盲区地图');
    const { run } = await runTemplate(t, 'blindspot-scan');
    expect(run.status).toBe('succeeded');
    const scan = calls.find((c) => String(c.prompt).includes('这个人记录下来'));
    expect(scan).toBeDefined();
    expect(scan.prompt).toContain('下半年广告预算会增加');
    expect(scan.prompt).toContain('竞争对手不会降价');
    expect(scan.prompt).toContain('测试盲区地图');
    expect(scan.prompt).not.toContain('{{');
  }, 60_000);
});

describe('asymmetric-radar and consensus-check', () => {
  it('asymmetric-radar: the research prompt carries the field and the 最大损失 and 最小验证 constraints', async () => {
    const t = await freshApp();
    const { calls } = stub(t);
    const { run } = await runTemplate(t, 'asymmetric-radar', { field: 'AI 工具出海' });
    expect(run.status).toBe('succeeded');
    const research = calls.find((c) => String(c.prompt).includes('AI 工具出海'));
    expect(research).toBeDefined();
    expect(research.prompt).toContain('最大损失');
    expect(research.prompt).toContain('最小验证');
    expect(research.prompt).not.toContain('{{');
  }, 60_000);

  it('consensus-check: the research prompt carries the claim and asks for evidence for (支持) and against (反对) it', async () => {
    const t = await freshApp();
    const { calls } = stub(t);
    const { run } = await runTemplate(t, 'consensus-check', { claim: '学历越高越好找工作', situation: '在读硕士' });
    expect(run.status).toBe('succeeded');
    const research = calls.find((c) => String(c.prompt).includes('学历越高越好找工作'));
    expect(research).toBeDefined();
    expect(research.prompt).toContain('支持');
    expect(research.prompt).toContain('反对');
    expect(research.prompt).toContain('在读硕士');
  }, 60_000);

  it('consensus-check without a claim is refused before any model call', async () => {
    const t = await freshApp();
    const { spy } = stub(t);
    const { started } = await runTemplate(t, 'consensus-check', {});
    expect(started.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);
});

describe('GET /api/workflows/suggestions', () => {
  it('on an empty database it returns no items', async () => {
    const t = await freshApp();
    const res = await t.call('GET', '/api/workflows/suggestions');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [] });
  }, 60_000);

  it('after two active beliefs, beliefs-recheck is suggested with a reason containing 2; after creating it, it is no longer suggested', async () => {
    const t = await freshApp();
    await t.call('POST', '/api/beliefs', { statement: '判断甲', confidence: '中' });
    await t.call('POST', '/api/beliefs', { statement: '判断乙', confidence: '高' });
    const before = await t.call('GET', '/api/workflows/suggestions');
    expect(before.status).toBe(200);
    const suggestion = before.body.items.find((s: any) => s.templateId === 'beliefs-recheck');
    expect(suggestion).toBeDefined();
    expect(suggestion.reason).toContain('2');

    const created = await t.call('POST', '/api/workflows', { templateId: 'beliefs-recheck' });
    expect(created.status).toBe(200);
    const after = await t.call('GET', '/api/workflows/suggestions');
    expect(after.body.items.map((s: any) => s.templateId)).not.toContain('beliefs-recheck');
  }, 60_000);
});

describe('moneyMonth counts income as a valid record (found by the test agent, 2026-11-17)', () => {
  it('sums income on its own, mentions it, and does not report it as invalid', async () => {
    const { moneyMonth } = await import('../../apps/server/src/workflows/insights.js');
    const r = moneyMonth([
      { entry_date: '2026-11-10', data: { direction: 'income', amount: 12000 } },
      { entry_date: '2026-11-11', data: { direction: 'spend', amount: 3000, category: '房租' } },
      { entry_date: '2026-10-05', data: { direction: 'income', amount: 11000 } },
    ], '2026-11-17');
    expect(r.items[0].now.income).toBe(12000);
    expect(r.items[0].before.income).toBe(11000);
    expect(r.items[0].invalid).toBe(0);
    expect(r.text).toContain('收入 12000 元');
    expect(r.text).not.toContain('无效');
  });

  it('a month with only income still produces a message', async () => {
    const { moneyMonth } = await import('../../apps/server/src/workflows/insights.js');
    expect(moneyMonth([{ entry_date: '2026-11-10', data: { direction: 'income', amount: 5000 } }], '2026-11-17').count).toBe(1);
  });
});
