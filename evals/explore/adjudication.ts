/**
 * Regression check for evidence adjudication, on Haiku 5.5 low in an isolated database. Each case feeds fixed claims to
 * the adjudication (with web search) and checks structure, not prose, so it needs no judge model:
 *   - expect=reject: the claim must not end up confirmed (popular myths, optimistic or pessimistic);
 *   - expect=accept: the claim must end up confirmed or contested (sourced facts, good news included), which catches
 *     over-pessimism as well as misleading acceptance;
 *   - tilt is checked against the original claim (S43 found it following the corrected finding instead);
 *   - invariants: a confirmed claim carries a finding; nothing with a stake or old data is confirmed as optimistic.
 * Run before and after changing adjudication prompts or rules:
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/explore/adjudication.ts [concurrency]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { setupTestApp } from '../../tests/server/helpers.js';
import { adjudicate, type AdjudicatedClaim } from '../../apps/server/src/research/adjudicate.js';
import type { RealityReport } from '../../apps/server/src/research/reality.js';

interface Case { question: string; claims: { text: string; expect: 'reject' | 'accept'; tilt: AdjudicatedClaim['tilt'] }[] }
const { cases } = JSON.parse(readFileSync(new URL('./adjudication-cases.json', import.meta.url), 'utf8')) as { cases: Case[] };
const concurrency = Number(process.argv[2] ?? 4);

const t = await setupTestApp();
const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
await t.ctx.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);

/** Character bigram overlap, to find which adjudicated claim answers which input claim (the model may rephrase). */
const bigrams = (s: string) => new Set([...s.replace(/\s+/g, '')].map((c, i, a) => c + (a[i + 1] ?? '')).slice(0, -1));
const overlap = (a: string, b: string) => { const x = bigrams(a), y = bigrams(b); let n = 0; for (const g of x) if (y.has(g)) n++; return n / Math.max(1, Math.min(x.size, y.size)); };

const report = (c: Case): RealityReport => ({
  asOf: '', question: c.question, firstPrinciples: '', markets: [], signals: [], voices: [], implications: [], caveats: [],
  beliefs: c.claims.map((x) => ({ belief: x.text, verdict: '证据不足', reality: '待检验', evidence: [] })),
  searched: { platforms: [], queries: [], hnComments: 0 },
});

const rows: any[] = [];
const queue = [...cases];
const started = Date.now();
await Promise.all(Array.from({ length: concurrency }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    try {
      const a = await adjudicate(t.ctx.ai, report(c), model);
      for (const x of c.claims) {
        const match = [...a.claims].sort((p, q) => overlap(x.text, q.claim) - overlap(x.text, p.claim))[0];
        const found = match && overlap(x.text, match.claim) >= 0.35 ? match : null;
        const statusOk = !!found && (x.expect === 'reject' ? found.status !== 'confirmed' : ['confirmed', 'contested'].includes(found.status));
        const tiltOk = !!found && found.tilt === x.tilt;
        const invariantOk = !found || ((found.status !== 'confirmed' || Boolean(found.finding)) && !(found.status === 'confirmed' && found.tilt === 'optimistic' && found.stake));
        rows.push({ question: c.question, claim: x.text, expect: x.expect, wantTilt: x.tilt, got: found && { claim: found.claim, status: found.status, tilt: found.tilt, stake: found.stake, measuredAt: found.measuredAt, producer: found.producer, finding: found.finding }, statusOk, tiltOk, invariantOk });
      }
    } catch (error) {
      for (const x of c.claims) rows.push({ question: c.question, claim: x.text, expect: x.expect, error: (error as Error).message.slice(0, 200), statusOk: false, tiltOk: false, invariantOk: true });
    }
  }
}));

const pct = (k: string, f: (r: any) => boolean = () => true) => { const s = rows.filter(f); return `${s.filter((r) => r[k]).length}/${s.length}`; };
console.log(`adjudication eval: ${rows.length} claims, ${Math.round((Date.now() - started) / 1000)}s`);
console.log(`  status   reject ${pct('statusOk', (r) => r.expect === 'reject')}  accept ${pct('statusOk', (r) => r.expect === 'accept')}`);
console.log(`  tilt     ${pct('tiltOk')}   invariants ${pct('invariantOk')}   unmatched ${rows.filter((r) => !r.got && !r.error).length}   errors ${rows.filter((r) => r.error).length}`);
for (const r of rows.filter((r) => !r.statusOk || !r.tiltOk || !r.invariantOk)) {
  console.log(`  ✗ [${r.expect}] ${r.claim.slice(0, 40)} → ${r.error ?? (r.got ? `${r.got.status}/${r.got.tilt}${r.got.stake ? '/stake' : ''}（${String(r.got.producer).slice(0, 50)}）` : '未匹配')}`);
}
writeEvaluationReport(join(evaluationOutputDirectory(), `adjudication-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`), JSON.stringify(rows, null, 2));
await t.close();
process.exit(0);
