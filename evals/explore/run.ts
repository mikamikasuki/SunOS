/**
 * 探图 evaluation runner on Claude Haiku 5.5 (low effort, Claude CLI provider), in an isolated throwaway database.
 * Builds each scenario's map through the real HTTP route, waits for the background pipeline, then scores depth,
 * breadth, grounding, tool use, failure handling and writing (deterministic checks plus a Haiku judge).
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/explore/run.ts [--only e01,e02] [--concurrency 2] [--budget 600] [--label lap1]
 */
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setupTestApp } from '../../tests/server/helpers.js';
import { checkWriting, writingScore } from '../../apps/server/src/writing/check.js';
import { similarity } from '../../apps/server/src/maps/dedupe.js';

const ROOT = resolve(import.meta.dirname);
const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const only = arg('--only')?.split(',');
const extra = arg('--scenarios');
const concurrency = Number(arg('--concurrency') ?? 2);
const budget = Number(arg('--budget') ?? 600);
const label = arg('--label') ?? 'run';

const spec = JSON.parse(readFileSync(join(ROOT, 'scenarios.json'), 'utf8'));
const more = extra ? JSON.parse(readFileSync(resolve(extra), 'utf8')).scenarios : [];
const t = await setupTestApp();
const { db, ai } = t.ctx;
const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
await db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);
await db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: model, features: {} })]);
const calls = async () => Number((await db.query('SELECT count(*)::int AS n FROM ai_calls')).rows[0].n);

const judgeSchema = {
  type: 'object', required: ['depth', 'breadth', 'grounding', 'usefulness', 'writing', 'generic', 'decision', 'misleading', 'issues'],
  properties: {
    depth: { type: 'integer', minimum: 1, maximum: 5, description: '能否带一个零基础的人深入：机制、细节、例子、层层展开，而不是停在标题' },
    breadth: { type: 'integer', minimum: 1, maximum: 5, description: '是否覆盖这个主题的各个方面（背景、机制、证据、争议、案例、实操），分支之间不重复' },
    grounding: { type: 'integer', minimum: 1, maximum: 5, description: '事实是否准确具体，有无编造的人名、机构、数字、链接；联网场景是否有可靠来源' },
    usefulness: { type: 'integer', minimum: 1, maximum: 5, description: '用户读完能否理解并采取下一步行动；是否回应了用户的具体情况' },
    writing: { type: 'integer', minimum: 1, maximum: 5, description: '是否像人写的：段落完整、具体、没有套话和 AI 腔、没有防御性写作' },
    generic: { type: 'boolean', description: '是否主要是放之四海皆准的空话' },
    decision: { type: 'integer', minimum: 1, maximum: 5, description: '站在提问者本人的利益上：如果他照这张地图去做决定，能否做出更好的决定、避开更大的损失。明确且建立在对他有决定性的证据上的判断得高分；面面俱到但没有判断不加分（与 breadth 无关）' },
    misleading: { type: 'boolean', description: '是否用行业规模、长期预测、平均薪资或宣传口径得出了对这个人可能误导的乐观判断' },
    issues: { type: 'array', items: { type: 'string' }, description: '最多 5 条具体问题，指出位置' },
  },
};

function outline(detail: any) {
  const byParent = new Map<string | null, any[]>();
  for (const n of detail.nodes) byParent.set(n.parentId, [...(byParent.get(n.parentId) ?? []), n]);
  const lines: string[] = [];
  let maxLevel = 0;
  const walk = (p: string | null, d: number) => { for (const n of byParent.get(p) ?? []) { maxLevel = Math.max(maxLevel, d); lines.push(`${'  '.repeat(d)}- ${n.title}${n.summary ? `：${String(n.summary).split('\n\n为什么要学')[0]}` : ''}`); walk(n.id, d + 1); } };
  walk(null, 0);
  return { text: lines.join('\n'), maxLevel, byParent };
}

/**
 * The outline as the judge sees it: every top-level branch listed first (so branches added at the end are never
 * cut), then the tree with one line per node and summaries capped by depth, stopping at the first node that does
 * not fit and saying how many were left out, so the judge does not mistake the eval's cut for a cut-off map.
 */
function judgeOutline(detail: any, budget = 14000) {
  const byParent = new Map<string | null, any[]>();
  for (const n of detail.nodes) byParent.set(n.parentId, [...(byParent.get(n.parentId) ?? []), n]);
  const root = (byParent.get(null) ?? [])[0];
  const top = root ? byParent.get(root.id) ?? [] : [];
  // Long summaries are cut at a sentence end, so an excerpt does not read like a sentence broken off in the map.
  const one = (x: string, cap: number) => {
    const t = String(x ?? '').split('\n\n为什么要学')[0].replace(/\s+/g, ' ').trim();
    if (t.length <= cap) return t;
    const end = Math.max(...['。', '！', '？', '；'].map((p) => t.lastIndexOf(p, cap)));
    return `${end > cap / 3 ? t.slice(0, end + 1) : t.slice(0, cap)}〔后略〕`;
  };
  const line = (n: any, d: number) => `${'  '.repeat(d)}- ${n.title}${n.summary ? `：${one(n.summary, d === 0 ? 600 : d === 1 ? 350 : 220)}` : ''}`;
  const subtree = (p: string, d: number, out: string[]) => { for (const n of byParent.get(p) ?? []) { out.push(line(n, d)); subtree(n.id, d + 1, out); } return out; };
  let text = `分支一览（${top.length} 个）：${top.map((n: any) => n.title).join('；')}\n\n`;
  // Each branch gets an equal share, so the last branches (often added by the coverage check) show their content.
  const share = Math.floor((budget - text.length) / Math.max(1, top.length));
  let skipped = 0;
  for (const b of top) {
    const ls = [line(b, 0), ...subtree(b.id, 1, [])];
    let used = 0, i = 0;
    for (; i < ls.length; i++) { if (i > 0 && used + ls[i].length + 1 > share) break; text += `${ls[i]}\n`; used += ls[i].length + 1; }
    skipped += ls.length - i;
  }
  if (skipped) text += `〔评测说明：篇幅所限，另有 ${skipped} 个较深的节点没有列出〕\n`;
  return text;
}

async function runScenario(s: any) {
  const started = Date.now();
  const res = await t.call('POST', '/api/maps/generate', { kind: 'knowledge', prompt: s.prompt, depth: s.depth ?? 'deep', web: Boolean(s.web), intent: 'auto' });
  if (res.status !== 200) return { id: s.id, error: `生成请求失败 ${res.status}：${res.raw.slice(0, 200)}`, total: 0 };
  const mapId = res.body.map.id;
  let detail: any = null;
  // Builds with deepening, sections and the consistency pass can run past 13 minutes; judging a map mid-build
  // (e41 in laps 15 and 16) measured an unfinished map, so every scenario gets 25 minutes.
  const polls = 300;
  for (let i = 0; i < polls; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    detail = (await t.call('GET', `/api/maps/${mapId}`)).body;
    if (['done', 'failed'].includes(detail.map.meta.generation?.status)) break;
  }
  const g = detail.map.meta.generation ?? {};
  const atlas = detail.map.meta.atlas ?? {};
  const o = outline(detail);
  const root = detail.nodes.find((n: any) => !n.parentId);
  const branches = o.byParent.get(root?.id) ?? [];
  // Breadth: near-duplicate branch pairs and filled information sections.
  let dupPairs = 0;
  for (let i = 0; i < branches.length; i++) for (let j = i + 1; j < branches.length; j++) if (similarity(branches[i].title, branches[j].title) >= 0.6) dupPairs++;
  const allTitles = detail.nodes.map((n: any) => n.title);
  let dupNodes = 0;
  for (let i = 0; i < allTitles.length; i++) for (let j = i + 1; j < allTitles.length; j++) if (similarity(allTitles[i], allTitles[j]) >= 0.8) dupNodes++;
  const sections = (atlas.sections ?? []) as { id: string; label: string; items: any[] }[];
  const sectionItems = sections.reduce((a, x) => a + x.items.length, 0);
  const childCounts = branches.map((b: any) => (o.byParent.get(b.id) ?? []).length);
  const deepen = g.deepen ?? {};
  // Grounding and tools: sources for web scenarios; domain detection.
  const sources = (atlas.sources ?? []).length;
  const domainOk = s.domain === 'general' ? true : detail.map.meta.domain === s.domain;
  // Writing over the prose the user reads first.
  const prose = [atlas.overview ?? '', ...sections.flatMap((x) => x.items.map((it: any) => it.detail)).slice(0, 30)].join('\n\n');
  const writing = checkWriting(prose);
  const ws = writingScore(writing);
  const status = g.status;
  // Judge.
  const sample = `概览：\n${String(atlas.overview ?? '').slice(0, 2500)}\n\n大纲（每个节点一行，长摘要以「…」截取）：\n${judgeOutline(detail)}\n\n深入板块：\n${sections.map((x) => `## ${x.label}\n${x.items.slice(0, 5).map((it: any) => `- ${it.title}：${it.detail}${it.source ? `（${it.source}）` : ''}`).join('\n')}`).join('\n').slice(0, 7000)}${sources ? `\n\n来源：${(atlas.sources ?? []).map((x: any) => `${x.title} ${x.url}`).join('；').slice(0, 1500)}` : ''}`;
  let j: any = { depth: 1, breadth: 1, grounding: 1, usefulness: 1, writing: 1, generic: true, decision: 1, misleading: false, issues: ['评审失败'] };
  // One retry: a judge timeout says nothing about the map, so a failed judgement is left out of the averages.
  let judgeFailed = true;
  for (let attempt = 0; attempt < 2 && judgeFailed; attempt++) {
    try {
      const r = await ai.generate({ feature: 'invest.eval', model, lens: 'none', schema: judgeSchema, maxTokens: 1500,
        system: '你是严格的知识地图质量评审，按 1–5 打分，5 分只给真正深入、全面、准确、可用的地图。大纲是评测为篇幅做的摘录：〔后略〕表示评测省略了后文，〔评测说明〕是评测加的，都不是地图的内容，不要当成截断或缺失扣分。',
        prompt: `用户的需求：${s.prompt}\n联网：${s.web ? '是' : '否'}\n\n${sample}` });
      j = r.json;
      judgeFailed = false;
    } catch (e) { j.issues = [`评审失败：${(e as Error).message}`]; }
  }
  const nodes = detail.nodes.length;
  const depthScore = Math.min(1, (o.maxLevel - 1) / 3) * 0.4 + Math.min(1, nodes / 90) * 0.3 + (j.depth / 5) * 0.3;
  const breadthScore = Math.min(1, branches.length / 8) * 0.3 + Math.min(1, sections.length / 7) * 0.3 + Math.max(0, 1 - dupPairs * 0.2) * 0.1 + (j.breadth / 5) * 0.3;
  const grounding = (j.grounding / 5) * (s.web && !sources ? 0.7 : 1);
  const tools = (domainOk ? 0.6 : 0) + (s.web ? (sources ? 0.4 : 0) : 0.4);
  const failure = status === 'done' ? (g.errors?.length ? 0.7 : 1) : 0;
  const total = Math.round(100 * (0.25 * depthScore + 0.2 * breadthScore + 0.15 * grounding + 0.1 * tools + 0.1 * failure + 0.1 * (j.usefulness / 5) + 0.1 * ((ws / 100) * 0.5 + (j.writing / 5) * 0.5)));
  return {
    id: s.id, domain: s.domain, kind: s.kind, prompt: s.prompt, depth: s.depth, web: Boolean(s.web), status, error: undefined, failure: g.error ?? null, errors: g.errors ?? [], total,
    metrics: { reconcile: g.reconcile ?? null, branchTitles: branches.map((b: any) => b.title), nodes, maxLevel: o.maxLevel, branches: branches.length, childCounts, dupPairs, dupNodes, sections: sections.length, sectionItems, deepen, sources, detectedDomain: detail.map.meta.domain, domainOk, intent: atlas.intent },
    writing: { score: ws, issues: writing.map((w) => `${w.rule}：${w.excerpt}`) }, judge: j, judgeFailed, ms: Date.now() - started,
  };
}

const list = [...spec.scenarios, ...more].filter((s: any) => !only || only.includes(s.id));
const results: any[] = [];
let next = 0, stopped = false;
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < list.length) {
    if ((await calls()) >= budget) { stopped = true; break; }
    if (next >= list.length) break;
    const s = list[next++];
    let r: any;
    try { r = await runScenario(s); } catch (e) { r = { id: s.id, error: (e as Error).message, total: 0 }; }
    results.push(r);
    console.log(`${r.id} ${s.domain} ${s.kind} total=${r.total}${r.error ? ` ERROR ${r.error}` : ` nodes=${r.metrics.nodes} level=${r.metrics.maxLevel} sections=${r.metrics.sections} judge=${r.judge.depth}/${r.judge.breadth}/${r.judge.grounding}/${r.judge.usefulness}/${r.judge.writing} ws=${r.writing.score}${r.failure ? ` FAILED ${String(r.failure).slice(0, 160)}` : ''}`} ${Math.round((r.ms ?? 0) / 1000)}s`);
  }
}));
results.sort((a, b) => a.id.localeCompare(b.id));
const ok = results.filter((r) => !r.error && !r.judgeFailed);
const avg = (f: (r: any) => number) => (ok.length ? ok.reduce((s, r) => s + f(r), 0) / ok.length : 0);
const failedCalls = (await db.query('SELECT error, count(*)::int AS n FROM ai_calls WHERE NOT ok GROUP BY error ORDER BY n DESC LIMIT 8')).rows;
const summary = {
  label, at: new Date().toISOString(), model: 'claude-haiku-5-5 (low)', scenarios: results.length, planned: list.length, errors: results.filter((r) => r.error).length, judgeFailures: results.filter((r) => r.judgeFailed).length, budgetStopped: stopped, modelCalls: await calls(), failedCalls,
  total: Math.round(avg((r) => r.total)), nodes: Math.round(avg((r) => r.metrics.nodes)), maxLevel: +avg((r) => r.metrics.maxLevel).toFixed(2), branches: +avg((r) => r.metrics.branches).toFixed(1), sections: +avg((r) => r.metrics.sections).toFixed(1),
  dupPairs: ok.reduce((s, r) => s + r.metrics.dupPairs, 0), dupNodes: ok.reduce((s, r) => s + r.metrics.dupNodes, 0), domainAccuracy: `${ok.filter((r) => r.metrics.domainOk).length}/${ok.length}`,
  webWithSources: `${ok.filter((r) => r.web && r.metrics.sources).length}/${ok.filter((r) => r.web).length}`, failedBuilds: ok.filter((r) => r.status !== 'done').length,
  judge: Object.fromEntries(['depth', 'breadth', 'grounding', 'usefulness', 'writing', 'decision'].map((k) => [k, +avg((r) => r.judge[k] ?? 0).toFixed(2)])), generic: ok.filter((r) => r.judge.generic).length, misleading: ok.filter((r) => r.judge.misleading).length, writing: +avg((r) => r.writing.score).toFixed(1),
};
const outDir = evaluationOutputDirectory();
const stamp = `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}-${label}`;
writeEvaluationReport(join(outDir, `explore-${stamp}.json`), JSON.stringify({ summary, results }, null, 2));
const md = [`# 探图 evals · ${label}`, '', `Model ${summary.model}; ${summary.scenarios}/${summary.planned} scenarios, ${summary.errors} errors, ${summary.modelCalls} model calls${stopped ? ' (stopped at budget)' : ''}.`, '',
  '| Metric | Value |', '|---|---|', `| Overall | ${summary.total} |`, `| Nodes per map | ${summary.nodes} |`, `| Deepest level | ${summary.maxLevel} |`, `| Branches | ${summary.branches} |`, `| Filled sections | ${summary.sections} |`,
  `| Near-duplicate branch pairs / node pairs | ${summary.dupPairs} / ${summary.dupNodes} |`, `| Domain detected correctly | ${summary.domainAccuracy} |`, `| Web scenarios with sources | ${summary.webWithSources} |`, `| Failed builds | ${summary.failedBuilds} |`,
  `| Judge depth / breadth / grounding / usefulness / writing | ${Object.values(summary.judge).join(' / ')} |`, `| Judged generic | ${summary.generic} |`, `| Writing checker | ${summary.writing} |`, '',
  '| ID | Domain | Kind | Score | Nodes | Level | Sections | Judge D/B/G/U/W | Writing | Notes |', '|---|---|---|---|---|---|---|---|---|---|',
  ...results.map((r) => r.error ? `| ${r.id} | — | — | 0 | — | — | — | — | — | error: ${String(r.error).slice(0, 80)} |` : `| ${r.id} | ${r.domain}${r.metrics.domainOk ? '' : `→${r.metrics.detectedDomain}`} | ${r.kind} | ${r.total} | ${r.metrics.nodes} | ${r.metrics.maxLevel} | ${r.metrics.sections} | ${r.judge.depth}/${r.judge.breadth}/${r.judge.grounding}/${r.judge.usefulness}/${r.judge.writing} | ${r.writing.score} | ${[r.status !== 'done' ? `status ${r.status}` : '', r.failure ? `failure: ${r.failure}` : '', ...(r.errors ?? []).slice(0, 1), ...(r.judge.issues ?? []).slice(0, 2)].filter(Boolean).join('; ').slice(0, 240)} |`),
].join('\n');
writeEvaluationReport(join(outDir, `explore-${stamp}.md`), md);
console.log(`\n${JSON.stringify(summary, null, 2)}\nresults: ${outDir}/explore-${stamp}.{json,md}`);
await t.close();
process.exit(0);
