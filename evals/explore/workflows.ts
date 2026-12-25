/**
 * Haiku 5.5 evals for the six 探索 workflows on the real engine in an isolated database. Each scenario runs a template
 * end to end, then checks: the run succeeded; the prose agrees with the tool nodes (winner, scores, time budget);
 * the writing checker; and a Haiku judge for usefulness and writing.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/explore/workflows.ts [--only w01] [--label lap1]
 */
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { join } from 'node:path';
import { setupTestApp, waitForRun } from '../../tests/server/helpers.js';
import { checkWriting, writingScore } from '../../apps/server/src/writing/check.js';

const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const only = arg('--only')?.split(',');
const label = arg('--label') ?? 'run';

interface Scenario { id: string; template: string; input: Record<string, string>; final: string; checks: ((steps: Record<string, any>, text: string) => string | null)[]; map?: string }

const squash = (x: string) => x.replace(/\s+/g, '');
const mentions = (field: (s: Record<string, any>) => string, what: string) => (s: Record<string, any>, text: string) => (squash(text).includes(squash(field(s))) ? null : `正文没有提到${what}「${field(s)}」`);
const scoresKept = (s: Record<string, any>, text: string) => {
  const wrong = (s.rank?.ranked ?? []).filter((r: any) => text.includes(r.name) && /\d+(\.\d)?\s?分/.test(text) && !text.includes(String(r.total)));
  return wrong.length ? `正文里的分数与计算结果不一致：${wrong.map((r: any) => `${r.name} 应为 ${r.total}`).join('、')}` : null;
};

const scenarios: Scenario[] = [
  { id: 'w01', template: 'explore-compare', final: 'write', input: { question: '第一台车选纯电还是插混', options: '纯电轿车（续航 600 公里）\n插电混动 SUV', priorities: '家里有充电桩，每年开 1.5 万公里，偶尔跑长途回老家（800 公里）' }, checks: [mentions((s) => s.rank.winner, '领先方案'), scoresKept] },
  { id: 'w02', template: 'explore-compare', final: 'write', input: { question: '孩子小学选哪所', options: '离家 500 米的普通公立\n通勤 40 分钟的重点公立\n一年学费 12 万的双语私立', priorities: '双职工，接送困难；预算有限' }, checks: [mentions((s) => s.rank.winner, '领先方案'), scoresKept] },
  { id: 'w03', template: 'explore-decide', final: 'premortem', input: { decision: '要不要辞职全职做独立开发', options: '辞职全职做\n保留工作，业余做一年\n不做', constraints: '存款够 14 个月开销，有房贷，产品月收入目前 3000 元' }, checks: [] },
  { id: 'w04', template: 'explore-decide', final: 'premortem', input: { decision: '父母养老：接来同住还是请住家保姆', options: '接来同住\n老家请住家保姆\n入住养老院', constraints: '父亲 78 岁，行动不便；我们住两居室' }, checks: [] },
  { id: 'w05', template: 'explore-plan', final: 'plan', input: { goal: '三个月通过日语 N2', days: '90', hours: '8', constraints: '已有 N3，听力弱' }, checks: [(s) => (Number.isFinite(s.budget?.values?.缓冲) ? null : '时间预算没有算出来')] },
  { id: 'w06', template: 'explore-plan', final: 'plan', input: { goal: '半年内把个人网站做成每月 100 个付费订阅', days: '180', hours: '6' }, checks: [(s) => (Number.isFinite(s.budget?.values?.需要周数) ? null : '时间预算没有算出来')] },
  { id: 'w07', template: 'explore-learn', final: 'lessons', input: { topic: '统计学入门，目标是能看懂 A/B 测试报告', level: '高中数学', hours: '4' }, checks: [(s) => (s.weeks?.values?.周数 > 0 ? null : '周数没有算出来'), (s) => (s.lessons?.count >= 5 ? null : `只讲了 ${s.lessons?.count} 个模块`)] },
  { id: 'w08', template: 'explore-learn', final: 'lessons', input: { topic: '家庭理财：从记账到指数基金定投', level: '零基础', hours: '2' }, checks: [(s) => (s.weeks?.values?.周数 > 0 ? null : '周数没有算出来')] },
  { id: 'w09', template: 'explore-research', final: 'write', input: { question: '2026 年个人养老金账户的缴费上限、税收优惠和领取条件', context: '在北京工作，年收入 30 万' }, checks: [(s) => (s.refs?.sources?.length ? null : '没有整理出任何来源'), (s, text) => (/\[\d+\]/.test(text) ? null : '正文没有引用编号')] },
  { id: 'w10', template: 'explore-research', final: 'write', input: { question: 'GLP-1 类减重药的效果、副作用和停药后的反弹证据' }, checks: [(s) => (s.refs?.sources?.length ? null : '没有整理出任何来源')] },
  { id: 'w11', template: 'explore-writeup', final: 'write', map: '# 租房避坑\n- 看房\n  - 采光和噪音：白天晚上各看一次\n  - 水压和热水：打开花洒试三分钟\n- 合同\n  - 押金条款：写明退还时间和扣款条件\n  - 提前退租：违约金一般是一个月租金\n- 入住\n  - 拍照留证：家具家电现状\n  - 抄表：水电燃气读数\n', input: { audience: '第一次在外地租房的大学毕业生', length: '1500' }, checks: [(s, text) => (text.includes('押金') ? null : '正文漏了押金')] },
  { id: 'w12', template: 'explore-writeup', final: 'write', map: '# 家庭急救箱\n- 外伤\n  - 碘伏和无菌纱布\n  - 创可贴\n- 发热\n  - 体温计\n  - 对乙酰氨基酚或布洛芬（按说明书剂量）\n- 何时去医院\n  - 高热超过三天\n  - 呼吸困难\n', input: { audience: '刚有孩子的父母', length: '1200' }, checks: [(s, text) => (text.includes('呼吸困难') ? null : '正文漏了就医信号')] },
];

const t = await setupTestApp();
const { db, ai } = t.ctx;
const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
await db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);
await db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: model, features: {} })]);

const judgeSchema = { type: 'object', required: ['usefulness', 'writing', 'faithful', 'issues'], properties: {
  usefulness: { type: 'integer', minimum: 1, maximum: 5, description: '是否回应了用户的具体情况，读完能否行动' },
  writing: { type: 'integer', minimum: 1, maximum: 5, description: '是否像人写的：完整段落、具体、没有套话和防御性写作' },
  faithful: { type: 'integer', minimum: 1, maximum: 5, description: '正文里的数字和结论是否与工具计算结果一致，没有自己改分数或编数字' },
  issues: { type: 'array', items: { type: 'string' } },
} };

const results: any[] = [];
for (const s of scenarios.filter((x) => !only || only.includes(x.id))) {
  const started = Date.now();
  const input = { ...s.input };
  if (s.map) input.map = (await t.call('POST', '/api/maps/import', { kind: 'knowledge', markdown: s.map })).body.map.id;
  const wf = await t.call('POST', '/api/workflows', { templateId: s.template });
  const run = await waitForRun(t, (await t.call('POST', `/api/workflows/${wf.body.id}/run`, { input })).body.runId, 20 * 60_000);
  const steps = Object.fromEntries(run.steps.map((x: any) => [x.nodeId, x.output ?? {}]));
  const fin = steps[s.final] ?? {};
  const text = String(fin.data?.markdown ?? fin.data?.analysis ?? fin.text ?? '');
  const failures = run.status === 'succeeded' ? s.checks.map((c) => { try { return c(steps, text); } catch (e) { return `检查出错：${(e as Error).message}`; } }).filter(Boolean) as string[] : [`运行失败：${run.error ?? run.steps.find((x: any) => x.status === 'failed')?.error}`];
  const ws = writingScore(checkWriting(text));
  const tools = Object.fromEntries(Object.entries(steps).filter(([k]) => ['rank', 'budget', 'weeks', 'refs', 'facts'].includes(k)).map(([k, v]: [string, any]) => [k, v.text ?? v.markdown ?? '']));
  let j: any = { usefulness: 1, writing: 1, faithful: 1, issues: ['评审失败'] };
  if (text) {
    try {
      j = (await ai.generate({ feature: 'invest.eval', model, lens: 'none', schema: judgeSchema, maxTokens: 1200, system: '你是严格的评审，5 分只给真正可用、写得好的结果。',
        prompt: `用户输入：${JSON.stringify(s.input)}\n\n工具计算结果：\n${JSON.stringify(tools).slice(0, 3000)}\n\n最终正文：\n${text.slice(0, 9000)}` })).json;
    } catch (e) { j.issues = [`评审失败：${(e as Error).message}`]; }
  }
  const total = Math.round(100 * ((run.status === 'succeeded' ? 0.25 : 0) + 0.15 * (failures.length ? Math.max(0, 1 - failures.length * 0.5) : 1) + 0.1 * (ws / 100) + 0.2 * (j.usefulness / 5) + 0.15 * (j.writing / 5) + 0.15 * (j.faithful / 5)));
  const r = { id: s.id, template: s.template, status: run.status, total, failures, writing: ws, judge: j, ms: Date.now() - started };
  results.push(r);
  console.log(`${s.id} ${s.template} ${run.status} total=${total} judge=${j.usefulness}/${j.writing}/${j.faithful} ws=${ws}${failures.length ? ` FAIL ${failures.join('；')}` : ''} ${Math.round(r.ms / 1000)}s`);
}
const avg = (f: (r: any) => number) => +(results.reduce((a, r) => a + f(r), 0) / Math.max(1, results.length)).toFixed(2);
const summary = { label, at: new Date().toISOString(), scenarios: results.length, succeeded: results.filter((r) => r.status === 'succeeded').length, checksFailed: results.reduce((a, r) => a + r.failures.length, 0),
  total: Math.round(avg((r) => r.total)), usefulness: avg((r) => r.judge.usefulness), writing: avg((r) => r.judge.writing), faithful: avg((r) => r.judge.faithful), writingChecker: avg((r) => r.writing),
  modelCalls: Number((await db.query('SELECT count(*)::int AS n FROM ai_calls')).rows[0].n) };
const out = evaluationOutputDirectory();
const stamp = `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}-${label}`;
writeEvaluationReport(join(out, `explore-workflows-${stamp}.json`), JSON.stringify({ summary, results }, null, 2));
console.log(JSON.stringify(summary, null, 2));
await t.close();
process.exit(0);
