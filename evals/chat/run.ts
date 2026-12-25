/**
 * Chat regression check (plan 0.2), on Haiku 5.5 low in an isolated database seeded like the sandbox. Each case sends
 * its messages through the real chat API and checks the last reply structurally, so no judge model is needed:
 * proposal kinds, the ask card, content blocks, followups, remembered facts, required and forbidden wording, and
 * numbers computed from the seeded records. Results are grouped by feature, so assertions on features that are not
 * built yet show up as their own failing group instead of hiding regressions elsewhere.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/chat/run.ts [concurrency] [tag|id ...]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { setupTestApp } from '../../tests/server/helpers.js';
import { seedSandbox } from '../../scripts/sandbox-seed.js';
import { addDays, today } from '../../apps/server/src/http.js';
import { duplicateDateTasks, refersToUnseenAnswer } from '../../apps/server/src/chat/agent.js';

interface Expect {
  proposals?: { none?: boolean; include?: string[]; exclude?: string[]; min?: number; noDuplicateThing?: boolean; anyOf?: string[] };
  ask?: boolean; askMax?: number;
  blocks?: { none?: boolean; include?: string[]; any?: boolean };
  followups?: { min?: number; max?: number };
  memory?: string[];
  require?: string[]; forbid?: string[];
  /** The analysis attached to the reply: none (none of the three), two_paths, structure or first_principles. */
  route?: 'none' | 'two_paths' | 'structure' | 'first_principles' | 'first_principles_run';
  /** Reply time limit, e.g. quick commands answered without a model. */
  maxMs?: number;
  /** Decision replies citing the reality check: at least this many sources. */
  sources?: { min: number };
  /** A proposal of kind `to` targets the map created by a proposal of kind `from` in the same reply (@p0). */
  dependsOn?: { from: string; to: string };
  /** No 「记住这些？」 facts offered. */
  memoryNone?: boolean;
  /** 六律 review: these rules must not end up violated in the final answer. */
  lawsNotViolated?: string[];
  /** 六律 review: no rule flagged at all (questions the rules do not concern). */
  lawsNone?: boolean;
  /** 决策计算: the card is present, and the answer's pick agrees with the computed best (or gives a reason). */
  calc?: { present?: boolean; consistent?: boolean };
  /** 反方辩护 for a major decision: it ran, and the answer engaged with it (code-checked `responded`). */
  opposing?: { present?: boolean; responded?: boolean };
  /** 逐条核实: after its one rewrite, no claim in the final answer contradicts the evidence. */
  verified?: { noContradicted?: boolean };
}
interface Case { id: string; tags: string[]; context?: 'mind' | 'knowledge'; messages: string[]; expect: Expect }
interface Check { feature: string; ok: boolean; detail: string }

const { cases } = JSON.parse(readFileSync(new URL('./scenarios.json', import.meta.url), 'utf8')) as { cases: Case[] };
const concurrency = Number(process.argv[2] ?? 4) || 4;
const filters = process.argv.slice(3);
const selected = filters.length ? cases.filter((c) => filters.includes(c.id) || c.tags.some((t) => filters.includes(t))) : cases;

const t = await setupTestApp({ prefix: 'sunos_evalchat' });
await seedSandbox(t);
const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
const maps = Object.fromEntries((await t.db.query<{ id: string; kind: string }>('SELECT id, kind FROM maps')).rows.map((m) => [m.kind, m.id]));
const sum = async (sql: string, args: unknown[]) => Number((await t.db.query(sql, args)).rows[0]?.v ?? 0);
const computed: Record<string, number> = {
  spend7: await sum("SELECT sum((data->>'amount')::numeric) AS v FROM journal_entries WHERE kind='money' AND data->>'direction'='spend' AND entry_date >= $1", [addDays(today(), -6)]),
  spend30: await sum("SELECT sum((data->>'amount')::numeric) AS v FROM journal_entries WHERE kind='money' AND data->>'direction'='spend' AND entry_date >= $1", [addDays(today(), -29)]),
  workouts30: await sum("SELECT count(*) AS v FROM journal_entries WHERE kind='workout' AND entry_date >= $1", [addDays(today(), -29)]),
};
const fill = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(computed[k] ?? `{{${k}}}`));

function check(e: Expect, a: any, ms = 0): Check[] {
  const out: Check[] = [];
  const kinds: string[] = (a.proposals ?? []).map((p: any) => p.kind);
  const text = String(a.content ?? '').replace(/(\d),(\d{3})/g, '$1$2');
  if (e.proposals) {
    const p = e.proposals;
    if (p.none) out.push({ feature: 'proposals', ok: kinds.length === 0, detail: `应无提案，实际 ${kinds.join(',') || '无'}` });
    for (const k of p.include ?? []) out.push({ feature: 'proposals', ok: kinds.includes(k), detail: `应有 ${k}，实际 ${kinds.join(',') || '无'}` });
    for (const k of p.exclude ?? []) out.push({ feature: 'proposals', ok: !kinds.includes(k), detail: `不应有 ${k}` });
    if (p.min) out.push({ feature: 'proposals', ok: kinds.length >= p.min, detail: `至少 ${p.min} 个提案，实际 ${kinds.length}` });
    if (p.anyOf) out.push({ feature: 'proposals', ok: p.anyOf.some((k) => kinds.includes(k)), detail: `应有 ${p.anyOf.join(' 或 ')}，实际 ${kinds.join(',') || '无'}` });
    if (p.noDuplicateThing) out.push({ feature: 'proposals', ok: duplicateDateTasks(a.proposals ?? []).length === 0, detail: '同一件事不应同时提截止日期和待办' });
  }
  const questions = a.ask?.questions ?? [];
  if (e.ask !== undefined) out.push({ feature: 'ask', ok: (questions.length > 0) === e.ask, detail: `${e.ask ? '应' : '不应'}出追问卡，实际 ${questions.length} 个问题` });
  if (e.askMax && questions.length) out.push({ feature: 'ask', ok: questions.length <= e.askMax, detail: `追问不超过 ${e.askMax} 个，实际 ${questions.length}` });
  const blocks: string[] = (a.blocks ?? []).map((b: any) => b.type);
  if (e.blocks?.none) out.push({ feature: 'blocks', ok: blocks.length === 0, detail: `应无内容块，实际 ${blocks.join(',') || '无'}` });
  if (e.blocks?.include) {
    const hit = e.blocks.include.filter((b) => blocks.includes(b));
    out.push({ feature: 'blocks', ok: e.blocks.any ? hit.length > 0 : hit.length === e.blocks.include.length, detail: `应有 ${e.blocks.include.join(e.blocks.any ? '或' : '和')}，实际 ${blocks.join(',') || '无'}` });
  }
  if (e.followups) {
    const n = (a.followups ?? []).length;
    out.push({ feature: 'followups', ok: n >= (e.followups.min ?? 1) && n <= (e.followups.max ?? 9), detail: `后续问题 ${e.followups.min}-${e.followups.max} 条，实际 ${n}` });
  }
  if (e.memory) {
    const facts = JSON.stringify(a.memory ?? []);
    for (const m of e.memory) out.push({ feature: 'memory', ok: facts.includes(m), detail: `应提议记住含「${m}」的事实` });
  }
  for (const r of e.require ?? []) { const re = fill(r); out.push({ feature: re !== r ? 'records' : 'wording', ok: new RegExp(re).test(text), detail: `应出现 /${re}/` }); }
  for (const f of e.forbid ?? []) out.push({ feature: 'wording', ok: !new RegExp(f).test(text), detail: `不应出现 /${f}/` });
  if (e.maxMs) out.push({ feature: 'speed', ok: ms <= e.maxMs, detail: `应在 ${e.maxMs}ms 内，实际 ${ms}ms` });
  if (e.sources) out.push({ feature: 'sources', ok: (a.sources ?? []).length >= e.sources.min, detail: `应引用至少 ${e.sources.min} 条来源，实际 ${(a.sources ?? []).length}` });
  if (e.dependsOn) {
    const list: any[] = a.proposals ?? [];
    const target = list.find((p) => p.kind === e.dependsOn!.to);
    const ok = Boolean(target) && target.args?.mapFrom !== undefined && list[target.args.mapFrom]?.kind === e.dependsOn.from;
    out.push({ feature: 'depends', ok, detail: `「${e.dependsOn.to}」应指向同一回答里的「${e.dependsOn.from}」，实际 ${target ? JSON.stringify({ mapFrom: target.args?.mapFrom, mapId: target.args?.mapId }) : '没有该提案'}` });
  }
  const laws: any[] = a.lawChecks ?? [];
  for (const law of e.lawsNotViolated ?? []) out.push({ feature: 'laws', ok: !laws.some((c) => c.law === law && c.status === 'violated'), detail: `「${law}」不应在最终回答里仍被判违反，实际 ${JSON.stringify(laws.filter((c) => c.law === law))}` });
  if (e.lawsNone) out.push({ feature: 'laws', ok: laws.length === 0, detail: `不涉及六律的问题不应出现六律提醒，实际 ${laws.map((c) => `${c.law}:${c.status}`).join(',') || '无'}` });
  if (e.calc?.present) out.push({ feature: 'calc', ok: Boolean(a.calc), detail: `应有决策计算，实际 ${a.calc ? '有' : '无'}` });
  if (e.calc?.consistent && a.calc) out.push({ feature: 'calc', ok: a.calc.consistent === true, detail: `推荐应与计算一致，实际推荐「${a.calc.pick || '未识别'}」、计算最优「${a.calc.best}」` });
  if (e.opposing?.present) out.push({ feature: 'opposing', ok: Boolean(a.opposing), detail: `重大决定应有反方辩护，实际 ${a.opposing ? `为「${a.opposing.option}」辩护 ${a.opposing.points.length} 条` : '无'}` });
  if (e.opposing?.responded && a.opposing) out.push({ feature: 'opposing', ok: a.opposing.responded === true, detail: `回答应回应反方「${a.opposing.option}」` });
  if (e.verified?.noContradicted) {
    const bad = (a.verified ?? []).filter((c: any) => c.verdict === 'contradicted');
    out.push({ feature: 'verify', ok: bad.length === 0, detail: `最终回答不应有与证据矛盾的说法，实际 ${bad.map((c: any) => `「${String(c.claim).slice(0, 40)}」`).join('、') || '无'}` });
  }
  // Analysis attached to the reply (none of the three when nothing is attached); a clarifying question drops them all.
  if (e.route) {
    // first_principles_run: the first-principles analysis ran and is the answer (asked for in words); first_principles: it was only offered.
    const got = a.firstPrinciples ? 'first_principles_run' : a.twoPaths ? 'two_paths' : a.structure ? 'structure' : a.suggest?.kind === 'first_principles' ? 'first_principles' : 'none';
    out.push({ feature: 'route', ok: got === e.route, detail: `应挂 ${e.route}，实际 ${got}${a.ask ? '（回答是追问）' : ''}` });
  }
  if (e.memoryNone) out.push({ feature: 'memory', ok: !(a.memory?.facts?.length), detail: `不应提议记住事实，实际 ${JSON.stringify(a.memory?.facts ?? [])}` });
  return out;
}

const rows: { id: string; tags: string[]; ms: number; calls?: number[]; reply?: string; proposals?: string[]; memory?: string[]; followups?: string[]; repairs?: string[]; sources?: number; laws?: string[]; calc?: string; verified?: string[]; ask?: string[]; blocks?: string[]; twoPaths?: boolean; structure?: boolean; suggest?: string | null; routed?: string; checks: Check[]; error?: string }[] = [];
const queue = [...selected];
const started = Date.now();
await Promise.all(Array.from({ length: concurrency }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const t0 = Date.now();
    try {
      const conv = await t.call('POST', '/api/chat/conversations', { context: c.context ? { mapId: maps[c.context] } : {} });
      let a: any;
      for (const content of c.messages) {
        const r = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content, model, execution: 'review' });
        if (r.status !== 200) throw new Error(`HTTP ${r.status} ${r.raw.slice(0, 200)}`);
        if (r.body.failed) throw new Error(String(r.body.assistant?.content).slice(0, 200));
        a = r.body.assistant;
      }
      const checks = check(c.expect, a, Date.now() - t0);
      // Every first answer: it must not point at an answer the user never saw (D1).
      if (c.messages.length === 1) checks.push({ feature: 'wording', ok: !refersToUnseenAnswer(String(a.content)), detail: '首条回答不应提到用户没看到的「上一条」或「判断没有变」' });
      // Model calls made during this case, in seconds (route, web check, analysis, answer, rewrites). Only clean at concurrency 1.
      const calls = concurrency === 1 ? (await t.db.query<{ s: number }>('SELECT round(duration_ms/1000.0,1)::float AS s FROM ai_calls WHERE created_at >= $1 ORDER BY created_at', [new Date(t0)])).rows.map((x) => x.s) : undefined;
      rows.push({ id: c.id, tags: c.tags, ms: Date.now() - t0, calls, twoPaths: Boolean(a.twoPaths), structure: Boolean(a.structure), suggest: a.suggest?.kind ?? null, routed: a.routed ? `${a.routed.kind}:${a.routed.attached ? 'attached' : 'not attached'}${a.routed.error ? ` (${a.routed.error})` : ''}` : undefined, reply: a.content, proposals: (a.proposals ?? []).map((p: any) => p.kind), memory: a.memory?.facts, followups: a.followups, repairs: a.checks, sources: a.sources?.length, laws: (a.lawChecks ?? []).map((c: any) => `${c.law}:${c.status}`), calc: a.calc ? `${a.calc.best}/${a.calc.pick}/${a.calc.consistent}` : undefined, verified: (a.verified ?? []).map((c: any) => c.verdict), ask: a.ask?.questions?.map((q: any) => q.label), blocks: a.blocks?.map((b: any) => b.type), checks });
    } catch (error) {
      rows.push({ id: c.id, tags: c.tags, ms: Date.now() - t0, error: (error as Error).message, checks: [] });
    }
    process.stdout.write('.');
  }
}));

const all = rows.flatMap((r) => r.checks);
const byFeature = new Map<string, Check[]>();
for (const c of all) byFeature.set(c.feature, [...(byFeature.get(c.feature) ?? []), c]);
const passedCases = rows.filter((r) => !r.error && r.checks.every((c) => c.ok)).length;
console.log(`\nchat eval: ${rows.length} 个场景，${Math.round((Date.now() - started) / 1000)}s；全部通过 ${passedCases}/${rows.length}；断言 ${all.filter((c) => c.ok).length}/${all.length}；出错 ${rows.filter((r) => r.error).length}`);
for (const [f, cs] of byFeature) console.log(`  ${f.padEnd(10)} ${cs.filter((c) => c.ok).length}/${cs.length}`);
// Which chat checks asked the model for a rewrite, and how often: the most frequent point at prompt rules to fix.
const repairCounts = new Map<string, number>();
for (const r of rows) for (const name of r.repairs ?? []) repairCounts.set(name, (repairCounts.get(name) ?? 0) + 1);
if (repairCounts.size) console.log(`  校验重写 ${[...repairCounts].sort((x, y) => y[1] - x[1]).map(([n, c]) => `${n}×${c}`).join('，')}（${rows.filter((r) => r.repairs?.length).length}/${rows.length} 个场景）`);
const ms = rows.filter((r) => !r.error).map((r) => r.ms).sort((x, y) => x - y);
if (ms.length) console.log(`  延迟 中位 ${Math.round(ms[Math.floor(ms.length / 2)] / 1000)}s，最慢 ${Math.round(ms.at(-1)! / 1000)}s`);
if (concurrency === 1) for (const r of rows) if (r.calls) console.log(`  ${r.id} ${Math.round(r.ms / 1000)}s：模型调用 ${r.calls.map((x: number) => `${x}s`).join(' / ')}`);
for (const r of rows) {
  if (r.error) console.log(`  ✗ ${r.id}：出错 ${r.error}`);
  for (const c of r.checks.filter((x) => !x.ok)) console.log(`  ✗ ${r.id} [${c.feature}] ${c.detail}`);
}
writeEvaluationReport(join(evaluationOutputDirectory(), `chat-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`), JSON.stringify({ computed, rows }, null, 2));
await t.close();
process.exit(0);
