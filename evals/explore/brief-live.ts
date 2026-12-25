/**
 * Live check of the 孙学日报 on Haiku 5.5 in an isolated database: real sources, real selection, printed summary.
 *   caffeinate -i node --env-file=.env --import tsx evals/explore/brief-live.ts
 */
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { join } from 'node:path';
import { setupTestApp } from '../../tests/server/helpers.js';
import { buildBrief } from '../../apps/server/src/brief/brief.js';

const t = await setupTestApp();
const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
await t.ctx.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);
await t.ctx.db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: model, features: {} })]);
const started = Date.now();
const row = (await t.ctx.db.query("INSERT INTO daily_briefs(status) VALUES ('running') RETURNING id")).rows[0];
try { await buildBrief(t.ctx.db, t.ctx.ai, row.id, {}); } catch (e) { console.log('FAILED', (e as Error).message); }
const b = (await t.call('GET', `/api/brief/${row.id}`)).body;
console.log(`status=${b.status} ${Math.round((Date.now() - started) / 1000)}s candidates=${b.stats.candidates} items=${b.items.length} news=${b.items.filter((x: any) => x.kind !== 'deep').length} deep=${b.items.filter((x: any) => x.kind === 'deep').length} webError=${b.stats.webError ?? ''}`);
console.log(`theme: ${b.theme}`);
for (const it of b.items) console.log(`- [${it.kind === 'deep' ? '项目' : '新闻'}·${it.level}] ${it.keyword} | ${it.headline} | ${it.sourceLabel} ${it.date ?? ''} ${it.url}\n    why: ${it.why}`);
const outDir = evaluationOutputDirectory();
writeEvaluationReport(join(outDir, `brief-live-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`), JSON.stringify(b, null, 2));
await t.close();
process.exit(0);
