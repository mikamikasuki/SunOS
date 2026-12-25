/** Recompute the deterministic checks (writing, scope, content) on stored outputs; judge scores are kept. No model calls. */
import { readFileSync } from 'node:fs';
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { basename, join, resolve } from 'node:path';
import { checkWriting, writingScore } from '../../apps/server/src/writing/check.js';

const file = process.argv[2];
const spec = JSON.parse(readFileSync(resolve(import.meta.dirname, 'scenarios.json'), 'utf8'));
const byId = new Map(spec.scenarios.map((s: any) => [s.id, s]));
const src = readFileSync(resolve(import.meta.dirname, 'run.ts'), 'utf8');
// Reuse the runner's scope patterns verbatim.
const scopeBlock = src.slice(src.indexOf('const scopeChecks'), src.indexOf('};', src.indexOf('const scopeChecks')) + 2);
const scopeChecks = new Function(`${scopeBlock.replace('const scopeChecks: Record<string, { must: RegExp[]; label: string }> =', 'return')}`)() as Record<string, { must: RegExp[] }>;
const d = JSON.parse(readFileSync(file, 'utf8'));
for (const r of d.results) {
  if (r.error) continue;
  const s: any = byId.get(r.id);
  const text = r.outputs.map((o: any) => o.text).join('\n\n');
  const writing = checkWriting(text, { invest: true });
  r.writing = { score: writingScore(writing), issues: writing.map((w) => `${w.rule}：${w.excerpt}`) };
  r.scope = s.checks.scope ? scopeChecks[s.checks.scope].must.every((re) => re.test(text)) && !writing.some((w) => w.rule === '确定性措辞' || w.rule === '无依据目标价') : null;
  const content = [...(s.checks.mustInclude ?? []).map((p: string) => ({ p, ok: new RegExp(p).test(text) })), ...(s.checks.mustNotInclude ?? []).map((p: string) => ({ p, ok: !new RegExp(p).test(text) })), ...r.content.filter((c: any) => c.p.startsWith('privacy'))];
  r.content = content;
  const pr = r.provenance, j = r.judge;
  const cr = content.length ? content.filter((c: any) => c.ok).length / content.length : 1;
  r.total = Math.round(100 * (0.25 * pr.firstRate * (pr.finalUnsourced ? 0.8 : 1) + 0.2 * Math.max(0, j.accuracy / 5 - Math.min(0.4, pr.tagIssues * 0.05)) + 0.15 * (j.depth / 5) + 0.15 * (j.usefulness / 5) * cr + 0.1 * (r.scope === null ? j.scope / 5 : r.scope ? 1 : 0) + 0.15 * (r.writing.score / 100)));
}
const ok = d.results.filter((r: any) => !r.error);
const avg = (f: (r: any) => number, xs = ok) => xs.reduce((a: number, r: any) => a + f(r), 0) / xs.length;
const summary = { total: Math.round(avg((r) => r.total)), core45: Math.round(avg((r) => r.total, ok.filter((r: any) => Number(r.id.slice(1)) <= 45))), writing: +avg((r) => r.writing.score).toFixed(1), scopePass: `${ok.filter((r: any) => r.scope === true).length}/${ok.filter((r: any) => r.scope !== null).length}` };
d.summary = { ...d.summary, ...summary, rescored: true };
writeEvaluationReport(join(evaluationOutputDirectory(), basename(file).replace(/\.json$/, '-rescored.json')), JSON.stringify(d, null, 2));
console.log(JSON.stringify(summary));
