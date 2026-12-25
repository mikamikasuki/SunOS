import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { addDays, today } from '../../apps/server/src/http.js';
import { rows } from '../../apps/server/src/db.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// 「孙学」 flows: the data sources body_signals / beliefs_open / lessons_broken, the four new templates, and the chat
// use_template proposal. Each test gets its own isolated database; the model is stubbed with vi.spyOn and no real
// model call is made. Chat stubs answer by the request's schema: research (has `report`), two_paths (has
// `conventional`), chat (has `reply`).

const PREFIX = 'sunos_test_flows_sunxue';
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };
const modelRef = { providerId: 'fake', model: 'claude-haiku-5-5', effort: 'low' };
const wrap = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: modelRef, durationMs: 1 });
const textCall = (text: string) => ({ text, json: null, usage, model: modelRef, durationMs: 1 });

const RESEARCH_REPORT = '测试研究报告：同类人的实际结果如下，成功比例约三成。[1]';
const FAIR = {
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
  test: { signal: '月收入与存款余额', by: '2027 年 6 月', ifConventional: '存款低于 5 万', ifSunxue: '拿到第二个付费项目' },
};

type Step = unknown | ((req: any) => unknown);

/** Installs the model stub. Chat steps are used in order, the last one repeats (repair turns). */
function installStub(t: TestApp, chatSteps: Step[] = [{ reply: '测试回复', proposals: [], lookups: [] }]) {
  const calls: any[] = [];
  let i = 0;
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    calls.push(req);
    const props = req.schema?.properties ?? {};
    if ('conventional' in props) return wrap(structuredClone(FAIR)) as any;
    if ('report' in props) return wrap({ report: RESEARCH_REPORT, sources: [] }) as any;
    if ('reply' in props) {
      const step = chatSteps[Math.min(i++, chatSteps.length - 1)];
      return wrap(typeof step === 'function' ? (step as (r: any) => unknown)(req) : step) as any;
    }
    return textCall('测试输出') as any;
  });
  return { spy, calls };
}

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ id, type, name: id, position: pos, config, ...extra });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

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

/** A one-step flow: trigger → data node. Returns the data node's output. */
async function runSource(t: TestApp, config: Record<string, unknown>) {
  const wf = await t.call('POST', '/api/workflows', { name: '数据源探测', graph: { nodes: [N('trigger', 'trigger'), N('src', 'data', config)], edges: [E('trigger', 'src')] } });
  expect(wf.status).toBe(200);
  const started = await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input: {} });
  expect(started.status).toBe(200);
  const run = await waitForRun(t, started.body.runId);
  expect(run.status).toBe('succeeded');
  return run.steps.find((s: any) => s.nodeId === 'src')?.output as { items: any[]; text: string; count: number };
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

/** 31 days of resting heart rate ending yesterday; the last three days are `recent` when given. Baseline 50..54 (median 52). */
async function seedRestingHr(t: TestApp, recent: number | null) {
  for (let k = 1; k <= 31; k++) {
    const day = addDays(today(), -k);
    const value = recent !== null && k <= 3 ? recent : 50 + (k % 5);
    await t.db.query('INSERT INTO health_metrics(metric,value,unit,day,recorded_at,source) VALUES ($1,$2,$3,$4,$5,$6)', ['resting_hr', value, 'bpm', day, `${day}T12:00:00`, 'manual']);
  }
}

async function seedSleep(t: TestApp, hours: number, nights = 7) {
  for (let k = 1; k <= nights; k++) {
    await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'sleep','睡眠','',$2)", [addDays(today(), -k), JSON.stringify({ hours })]);
  }
}

// ---------------------------------------------------------------------------
// 1-3. body_signals
// ---------------------------------------------------------------------------

describe('data source body_signals', () => {
  it('1: on an empty database it returns count 0 and says the records are insufficient, without crashing', async () => {
    const t = await freshApp();
    const out = await runSource(t, { source: 'body_signals' });
    expect(out.count).toBe(0);
    expect(out.items).toEqual([]);
    expect(out.text).toContain('记录不足');
  }, 60_000);

  it('2: a raised resting heart rate over the last 3 days gives a deviation item named 静息心率 with the recent and baseline numbers', async () => {
    const t = await freshApp();
    await seedRestingHr(t, 60);
    const out = await runSource(t, { source: 'body_signals' });
    expect(out.count).toBeGreaterThanOrEqual(1);
    const dev = out.items.find((i: any) => i.type === 'deviation' && i.name === '静息心率');
    expect(dev).toBeDefined();
    expect(dev.recent).toBe(60);
    expect(dev.baseline).toBe(52);
    expect(out.text).toContain('60次/分');
    expect(out.text).toContain('52次/分');
  }, 60_000);

  it('3: seven nights of 5.5 h sleep against the target gives a sleep_debt item and the text mentions 睡眠欠账', async () => {
    const t = await freshApp();
    await seedSleep(t, 5.5, 7);
    const out = await runSource(t, { source: 'body_signals' });
    const debt = out.items.find((i: any) => i.type === 'sleep_debt');
    expect(debt).toBeDefined();
    expect(debt.nights).toBe(7);
    expect(out.text).toContain('睡眠欠账');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 4. beliefs_open
// ---------------------------------------------------------------------------

describe('data source beliefs_open', () => {
  it('4: two active judgments are listed with their conditions (or the note that none was written); the settled one is absent', async () => {
    const t = await freshApp();
    const withCond = await t.call('POST', '/api/beliefs', { statement: '未结案的判断甲', confidence: '高', conditions: '合同签不下来就错了' });
    expect(withCond.status).toBe(201);
    const noCond = await t.call('POST', '/api/beliefs', { statement: '未结案的判断乙', confidence: '中' });
    expect(noCond.status).toBe(201);
    const settled = await t.call('POST', '/api/beliefs', { statement: '已经结案的判断丙', confidence: '高', conditions: '数据没更新就错' });
    expect(settled.status).toBe(201);
    const review = await t.call('POST', `/api/beliefs/${settled.body.id}/review`, { verdict: 'confirmed', outcome: '现实证实了' });
    expect(review.status).toBe(200);

    const out = await runSource(t, { source: 'beliefs_open' });
    expect(out.count).toBe(2);
    expect(out.items.map((i: any) => i.statement).sort()).toEqual(['未结案的判断乙', '未结案的判断甲']);
    expect(out.text).toContain('未结案的判断甲');
    expect(out.text).toContain('合同签不下来就错了');
    expect(out.text).toContain('未结案的判断乙');
    expect(out.text).toContain('没有写改主意的条件');
    expect(out.text).not.toContain('已经结案的判断丙');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 5. lessons_broken
// ---------------------------------------------------------------------------

describe('data source lessons_broken', () => {
  it('5: a rule broken once is not listed; a rule broken twice is listed with 又犯了 2 次 and the latest evidence; malformed repeat rows are ignored', async () => {
    const t = await freshApp();
    const reflect = (day: string, repeat: unknown) => t.db.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','',$2)", [day, JSON.stringify({ repeat })]);
    await reflect(addDays(today(), -10), { rule: '睡前不刷手机', evidence: '昨晚又刷到一点' });
    await reflect(addDays(today(), -5), { rule: '每天写日记', evidence: '第一次漏写' });
    await reflect(addDays(today(), -2), { rule: '每天写日记', evidence: '最近一次漏写，原话' });
    // Malformed: a string, a number rule, a null, and a row without a rule (twice each, so they would count if read).
    for (let k = 0; k < 2; k++) {
      await reflect(addDays(today(), -20 - k), 'just a string');
      await reflect(addDays(today(), -21 - k), { rule: 42, evidence: '规则不是文字' });
      await reflect(addDays(today(), -22 - k), null);
      await reflect(addDays(today(), -23 - k), { evidence: '没有规则' });
    }

    const out = await runSource(t, { source: 'lessons_broken' });
    expect(out.count).toBe(1);
    expect(out.items).toHaveLength(1);
    expect(out.items[0]).toMatchObject({ rule: '每天写日记', broken: 2, evidence: '最近一次漏写，原话' });
    expect(out.text).toContain('又犯了 2 次');
    expect(out.text).toContain('最近一次漏写，原话');
    expect(out.text).not.toContain('睡前不刷手机');
    expect(out.text).not.toContain('规则不是文字');
    expect(out.text).not.toContain('没有规则');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 6. body-signal-alert
// ---------------------------------------------------------------------------

describe('template body-signal-alert', () => {
  it('6a: on a normal day no inbox item is created and the run makes no model call', async () => {
    const t = await freshApp();
    await seedRestingHr(t, null);
    const { spy, calls } = installStub(t);
    const { workflowId, run } = await runTemplate(t, 'body-signal-alert');
    expect(run.status).toBe('succeeded');
    expect(await inboxFor(t, workflowId)).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  it('6b: with a raised resting heart rate one inbox item is created whose title has 身体信号 and whose body has the numbers; no model call', async () => {
    const t = await freshApp();
    await seedRestingHr(t, 60);
    const { calls } = installStub(t);
    const { workflowId, run } = await runTemplate(t, 'body-signal-alert');
    expect(run.status).toBe('succeeded');
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('身体信号');
    expect(items[0].body).toContain('60次/分');
    expect(items[0].body).toContain('52次/分');
    expect(calls).toHaveLength(0);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 7. beliefs-evidence
// ---------------------------------------------------------------------------

describe('template beliefs-evidence', () => {
  it('7a: with no active judgment there is no model call and no inbox item', async () => {
    const t = await freshApp();
    const { calls } = installStub(t);
    const { workflowId, run } = await runTemplate(t, 'beliefs-evidence');
    expect(run.status).toBe('succeeded');
    expect(calls).toHaveLength(0);
    expect(await inboxFor(t, workflowId)).toHaveLength(0);
  }, 60_000);

  it('7b: with one judgment the research prompt carries the judgment and 反对, and the inbox item is made from the report', async () => {
    const t = await freshApp();
    const made = await t.call('POST', '/api/beliefs', { statement: '测试判断：远程办公会让团队产出下降', confidence: '中', conditions: '两个季度的产出数据连续上升就错' });
    expect(made.status).toBe(201);
    const { calls } = installStub(t);
    const { workflowId, run } = await runTemplate(t, 'beliefs-evidence');
    expect(run.status).toBe('succeeded');
    const research = calls.find((c) => 'report' in (c.schema?.properties ?? {}));
    expect(research).toBeDefined();
    expect(String(research.prompt)).toContain('测试判断：远程办公会让团队产出下降');
    expect(String(research.prompt)).toContain('反对');
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].body).toContain(RESEARCH_REPORT);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 8. rules-review
// ---------------------------------------------------------------------------

describe('template rules-review', () => {
  it('8a: with no rule broken twice nothing is sent and there is no model call', async () => {
    const t = await freshApp();
    await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','',$2)", [addDays(today(), -3), JSON.stringify({ repeat: { rule: '只犯过一次的规则', evidence: '只一次' } })]);
    const { calls } = installStub(t);
    const { workflowId, run } = await runTemplate(t, 'rules-review');
    expect(run.status).toBe('succeeded');
    expect(calls).toHaveLength(0);
    expect(await inboxFor(t, workflowId)).toHaveLength(0);
  }, 60_000);

  it('8b: with a rule broken twice the llm prompt carries the rule and the evidence, and an inbox item is created', async () => {
    const t = await freshApp();
    for (const [day, evidence] of [[-6, '第一次晚上十二点才睡'], [-2, '昨晚又十二点才睡，没有做到']] as const) {
      await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,'reflection','每日复盘','',$2)", [addDays(today(), day), JSON.stringify({ repeat: { rule: '每晚十一点前关灯', evidence } })]);
    }
    const { calls } = installStub(t);
    const { workflowId, run } = await runTemplate(t, 'rules-review');
    expect(run.status).toBe('succeeded');
    const llm = calls.find((c) => String(c.prompt ?? '').includes('每晚十一点前关灯'));
    expect(llm).toBeDefined();
    expect(String(llm.prompt)).toContain('昨晚又十二点才睡，没有做到');
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('1 条规则需要改小');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 9. decision-two-paths
// ---------------------------------------------------------------------------

describe('template decision-two-paths', () => {
  const QUESTION = '工作三年，要不要辞职读全日制 MBA';
  const SITUATION = '我 30 岁，月薪 2 万，存款 40 万，没有房贷';

  it('9a: with question and situation the inbox body has both paths; the comparison prompt carries the situation and the research report', async () => {
    const t = await freshApp();
    const { calls } = installStub(t);
    const { workflowId, run } = await runTemplate(t, 'decision-two-paths', { question: QUESTION, situation: SITUATION });
    expect(run.status).toBe('succeeded');
    const paths = calls.find((c) => 'conventional' in (c.schema?.properties ?? {}));
    expect(paths).toBeDefined();
    expect(String(paths.prompt)).toContain(SITUATION);
    expect(String(paths.prompt)).toContain(RESEARCH_REPORT);
    const items = await inboxFor(t, workflowId);
    expect(items).toHaveLength(1);
    expect(items[0].body).toContain('传统路径');
    expect(items[0].body).toContain('孙学路径');
  }, 60_000);

  it('9b: without question the run fails with a clear error and does not hang', async () => {
    const t = await freshApp();
    const { calls } = installStub(t);
    const { run, started } = await runTemplate(t, 'decision-two-paths', { situation: SITUATION });
    // The run is refused up front with the required input named, so it never starts a model call.
    if (started.status !== 200) {
      expect(started.status).toBe(400);
      expect(started.body.error.code).toBe('INPUT_REQUIRED');
      expect(started.body.error.message).toContain('要做的选择');
      expect(calls.length).toBe(0);
      return;
    }
    expect(run.status).toBe('failed');
    expect(String(run.error)).toContain('还没有写要做的选择');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 10. morning-health
// ---------------------------------------------------------------------------

describe('template morning-health', () => {
  it('10: the readiness prompt carries the body-signal text (身体信号) and the numbers', async () => {
    const t = await freshApp();
    await seedRestingHr(t, 60);
    const { calls } = installStub(t);
    const { run } = await runTemplate(t, 'morning-health');
    expect(run.status).toBe('succeeded');
    const readiness = calls.find((c) => String(c.prompt ?? '').includes('最近 7 天数据'));
    expect(readiness).toBeDefined();
    expect(String(readiness.prompt)).toContain('身体信号');
    expect(String(readiness.prompt)).toContain('60次/分');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 11-15. use_template through chat
// ---------------------------------------------------------------------------

const apply = (t: TestApp, messageId: string, index: number) => t.call('POST', `/api/chat/messages/${messageId}/proposals/${index}/apply`);
const getMessage = async (t: TestApp, messageId: string) => (await t.call('GET', `/api/chat/messages/${messageId}`)).body;
const useStep = (args: Record<string, unknown>, title = '启用内置流程') => ({ reply: '好的，我来启用这个流程。', proposals: [{ kind: 'use_template', title, args }], lookups: [] });

async function chat(t: TestApp, steps: Step[], question = '帮我弄一个定期提醒的流程') {
  installStub(t, steps);
  const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
  const sent = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: question, execution: 'review' });
  expect(sent.status).toBe(200);
  return sent.body.assistant as any;
}

const workflowsOf = async (t: TestApp, templateId: string) => rows<{ id: string; template_id: string; enabled: boolean; inputs: any[] }>(t.db, 'SELECT id, template_id, enabled, inputs FROM workflows WHERE template_id=$1', [templateId]);

describe('chat use_template', () => {
  it('11: beliefs-recheck is offered as a pending proposal naming the template; applying it creates an enabled workflow with template_id and points to it', async () => {
    const t = await freshApp();
    const message = await chat(t, [useStep({ template: 'beliefs-recheck' })]);
    expect(message.proposals).toHaveLength(1);
    const p = message.proposals[0];
    expect(p.kind).toBe('use_template');
    expect(p.status).toBe('pending');
    expect(p.changes.join('\n')).toContain('判断簿复查提醒');

    const res = await apply(t, message.id, 0);
    expect(res.status).toBe(200);
    const [wf] = await workflowsOf(t, 'beliefs-recheck');
    expect(wf).toBeDefined();
    expect(wf.enabled).toBe(true);
    const saved = (await getMessage(t, message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.href).toBe(`/workflows/${wf.id}`);
  }, 60_000);

  it('12: structure-scan without topic is rejected and creates no workflow; with topic the workflow gets it as the default and is enabled', async () => {
    const t = await freshApp();
    const TOPIC = 'AI 编程工具对初级程序员岗位的影响';
    const missing = await chat(t, [useStep({ template: 'structure-scan' })]);
    expect(missing.proposals.filter((p: any) => p.kind === 'use_template')).toHaveLength(0);
    expect(missing.content).toContain('无法执行');
    expect(await workflowsOf(t, 'structure-scan')).toHaveLength(0);

    const given = await chat(t, [useStep({ template: 'structure-scan', inputs: { topic: TOPIC } })]);
    expect(given.proposals).toHaveLength(1);
    expect((await apply(t, given.id, 0)).status).toBe(200);
    const [wf] = await workflowsOf(t, 'structure-scan');
    expect(wf.enabled).toBe(true);
    const topic = wf.inputs.find((i: any) => i.key === 'topic');
    expect(topic.default).toBe(TOPIC);
  }, 60_000);

  it('13: decision-two-paths with question and situation creates the workflow and starts a run that appears in workflow_runs', async () => {
    const t = await freshApp();
    const message = await chat(t, [useStep({ template: 'decision-two-paths', inputs: { question: '要不要搬去另一座城市', situation: '单身，租房，存款 10 万' } })]);
    expect(message.proposals).toHaveLength(1);
    const res = await apply(t, message.id, 0);
    expect(res.status).toBe(200);
    const saved = (await getMessage(t, message.id)).proposals[0];
    expect(saved.status).toBe('applied');
    expect(saved.result.message).toContain('已开始运行');
    const [wf] = await workflowsOf(t, 'decision-two-paths');
    expect(saved.result.href).toBe(`/workflows/${wf.id}`);
    const { rows: runs } = await t.db.query('SELECT id FROM workflow_runs WHERE workflow_id=$1', [wf.id]);
    expect(runs.length).toBeGreaterThanOrEqual(1);
    // Let the background run finish while the stub is still installed, so no real model call is made.
    await waitForRun(t, runs[0].id, 30000);
  }, 60_000);

  it('14: an unknown template id is rejected with the list of valid ids; object-valued and array-valued inputs are ignored, never stored as [object Object]', async () => {
    const t = await freshApp();
    const unknown = await chat(t, [useStep({ template: 'no-such-flow' })]);
    expect(unknown.proposals.filter((p: any) => p.kind === 'use_template')).toHaveLength(0);
    expect(unknown.content).toContain('无法执行');
    expect(unknown.content).toContain('beliefs-recheck');
    expect(unknown.content).toContain('body-signal-alert');

    const objects = await chat(t, [useStep({ template: 'decision-two-paths', inputs: { question: '要不要学习编程', situation: { age: 30 }, extra: ['a', 'b'] } })]);
    expect(objects.proposals).toHaveLength(1);
    const p = objects.proposals[0];
    expect(p.args.inputs).toEqual({ question: '要不要学习编程' });
    expect(JSON.stringify(p)).not.toContain('[object Object]');

    const arrayTopic = await chat(t, [useStep({ template: 'structure-scan', inputs: { topic: ['数组不算'] } })]);
    expect(arrayTopic.proposals.filter((x: any) => x.kind === 'use_template')).toHaveLength(0);
    expect(JSON.stringify(arrayTopic)).not.toContain('[object Object]');
  }, 60_000);

  it('15: applying the same use_template proposal twice creates only one workflow', async () => {
    const t = await freshApp();
    const message = await chat(t, [useStep({ template: 'beliefs-recheck' })]);
    expect((await apply(t, message.id, 0)).status).toBe(200);
    expect((await apply(t, message.id, 0)).status).toBe(200);
    expect(await workflowsOf(t, 'beliefs-recheck')).toHaveLength(1);
  }, 60_000);
});
