/**
 * Live check of the 真实反馈 agent on Haiku 5.5 in an isolated database: builds one life map end to end and prints
 * the belief verdicts, hard data, sources and the recommended paths.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/explore/reality-live.ts "CS 毕业转什么方向合适"
 */
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { join } from 'node:path';
import { setupTestApp } from '../../tests/server/helpers.js';

const prompt = process.argv[2] ?? 'CS 毕业转什么方向合适';
const t = await setupTestApp();
const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
await t.ctx.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);
await t.ctx.db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: model, features: {} })]);
const started = Date.now();
const res = await t.call('POST', '/api/maps/generate', { kind: 'life', prompt });
let d: any;
for (let i = 0; i < 240; i++) {
  await new Promise((r) => setTimeout(r, 5000));
  d = (await t.call('GET', `/api/maps/${res.body.map.id}`)).body;
  if (['done', 'failed'].includes(d.map.meta.generation?.status)) break;
}
const r = d.map.meta.reality, life = d.map.meta.life;
console.log(`status=${d.map.meta.generation.status} ${Math.round((Date.now() - started) / 1000)}s errors=${JSON.stringify(d.map.meta.generation.errors ?? [])}`);
console.log('platforms:', r?.searched?.platforms?.join('、'), '| HN comments:', r?.searched?.hnComments);
for (const b of r?.beliefs ?? []) console.log(`- [${b.verdict}] ${b.belief} → ${b.reality} (${b.evidence?.length ?? 0} evidence)`);
for (const s of r?.signals ?? []) console.log(`  * ${s.metric}: ${s.value} (${s.source} ${s.date ?? ''}) ${s.url ?? ''}`);
for (const p of life?.paths ?? []) console.log(`> ${p.name} [${p.odds}] ${p.reality}`);
const outDir = evaluationOutputDirectory();
writeEvaluationReport(join(outDir, `reality-live-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`), JSON.stringify({ prompt, generation: d.map.meta.generation, reality: r, life, nodes: d.nodes.map((n: any) => n.title) }, null, 2));
await t.close();
process.exit(0);
