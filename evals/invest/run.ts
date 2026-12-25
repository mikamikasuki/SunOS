/**
 * Investment evaluation runner (Claude Haiku 5.5, low effort, via the Claude CLI provider).
 * Uses an isolated throwaway database, recorded live fixtures for keyless sources, and labelled synthetic data for
 * fictional companies. Never calls key-requiring providers or SEC live.
 *
 *   node --env-file=.env --import tsx evals/invest/run.ts [--only s01,s02] [--concurrency 3] [--label lap1]
 */
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { setupTestApp } from '../../tests/server/helpers.js';
import { InvestData, saveInvestSettings, getInvestSettings, yearsAgo } from '../../apps/server/src/domains/invest/data.js';
import { analyzeAsset, type SectionId } from '../../apps/server/src/domains/invest/analysis/asset.js';
import { strategyAnalysis } from '../../apps/server/src/domains/invest/analysis/strategy.js';
import { analyzePortfolio, privatize, type HoldingRow } from '../../apps/server/src/domains/invest/portfolio/analyze.js';
import { displayText, runRole, synthesize, type RoleId, type RoleOutput } from '../../apps/server/src/domains/invest/analysis/roles.js';
import { FactSheet, format } from '../../apps/server/src/domains/invest/facts.js';
import { checkWriting, writingScore } from '../../apps/server/src/writing/check.js';
import { syntheticChain, syntheticPrices, syntheticTickers, writeSecFixtures } from './synthetic.js';

const ROOT = resolve(import.meta.dirname);
const LIVE = join(ROOT, 'fixtures/live'), SYN = join(ROOT, 'fixtures/synthetic'), VARIANT = join(ROOT, 'fixtures/contradiction');
const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const only = arg('--only')?.split(',');
const concurrency = Number(arg('--concurrency') ?? 3);
const label = arg('--label') ?? 'run';
// --rejudge <results.json>: keep the stored outputs and deterministic checks, re-run only the judge (for fair before/after).
const rejudgeFile = arg('--rejudge');
const prior = rejudgeFile ? new Map<string, any>(JSON.parse(readFileSync(rejudgeFile, 'utf8')).results.map((r: any) => [r.id, r])) : null;

mkdirSync(LIVE, { recursive: true });
const nowFile = join(LIVE, 'now.txt');
if (!existsSync(nowFile)) writeFileSync(nowFile, new Date().toISOString());
process.env.INVEST_NOW = readFileSync(nowFile, 'utf8').trim();
const asOf = process.env.INVEST_NOW.slice(0, 10);
process.env.INVEST_FIXTURES = [SYN, LIVE].join(delimiter);
process.env.INVEST_RECORD = LIVE;
process.env.INVEST_OFFLINE_PROVIDERS = 'sec,tiingo,massive,alphavantage,fred';
process.env.INVEST_SYNTHETIC_TICKERS = [...syntheticTickers, 'SPY', 'QQQ', 'TLT'].join(',');

const spec = JSON.parse(readFileSync(join(ROOT, 'scenarios.json'), 'utf8'));
const t = await setupTestApp();
const { db, ai } = t.ctx;
const claudeModels = [{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }];
await db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify(claudeModels)]);
const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
await db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: model, features: {} })]);
// The SEC contact is only used to build fixture requests; SEC is in the offline list, so nothing is sent.
await saveInvestSettings(db, { ...(await getInvestSettings(db)), secUserAgent: 'SunOS evaluation fixtures eval@example.invalid' });

// ---------- synthetic data ----------
const earn = writeSecFixtures(SYN, asOf);
const data0 = await InvestData.create(db);
const y10 = (await data0.macro('rate10y', yearsAgo(5.2))).data;
const prices = syntheticPrices(asOf, earn, y10);
for (const [sym, bars] of Object.entries(prices)) await db.query("INSERT INTO invest_user_data(kind,symbol,label,as_of,data) VALUES ('prices',$1,'合成评测数据',$2,$3) ON CONFLICT (kind,symbol) DO UPDATE SET data=EXCLUDED.data, as_of=EXCLUDED.as_of", [sym, bars.at(-1)!.date, JSON.stringify(bars)]);
await db.query("INSERT INTO invest_user_data(kind,symbol,label,as_of,data) VALUES ('chain','NOVA','合成评测数据',$1,$2) ON CONFLICT (kind,symbol) DO UPDATE SET data=EXCLUDED.data", [asOf, JSON.stringify(syntheticChain(asOf, prices.NOVA.at(-1)!.close))]);

// ---------- portfolios ----------
const pfIds: Record<string, string> = {};
for (const [key, p] of Object.entries<any>(spec.portfolios)) {
  const row = await t.ctx.db.query('INSERT INTO invest_portfolios(name) VALUES ($1) RETURNING id', [p.name]);
  pfIds[key] = row.rows[0].id;
  for (const h of p.holdings) {
    const expiry = h.expiryDays ? new Date(Date.parse(asOf) + h.expiryDays * 86_400_000).toISOString().slice(0, 10) : null;
    await db.query('INSERT INTO invest_holdings(portfolio_id,symbol,asset_class,currency,quantity,cost_basis,price,option_type,strike,expiry,multiplier,meta) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [pfIds[key], h.symbol, h.optionType ? 'option' : h.assetClass ?? 'stock', h.currency ?? 'USD', h.quantity, h.costBasis ?? null, h.price ?? null, h.optionType ?? null, h.strike ?? null, expiry, h.optionType ? 100 : null, JSON.stringify(h.underlying ? { underlying: h.underlying } : {})]);
  }
}

// ---------- contradiction variant: ECB GBP leg shifted 3% ----------
function buildVariant() {
  mkdirSync(VARIANT, { recursive: true });
  for (const f of readdirSync(LIVE).filter((x) => x.startsWith('ecb-'))) {
    const rec = JSON.parse(readFileSync(join(LIVE, f), 'utf8'));
    if (!/D\.GBP\.EUR/.test(rec.url)) continue;
    const lines = rec.body.trim().split('\n');
    const head = lines[0].split(','), vi = head.indexOf('OBS_VALUE');
    rec.body = [lines[0], ...lines.slice(1).map((l: string) => { const c = l.split(','); c[vi] = String(+(Number(c[vi]) * 1.03).toFixed(5)); return c.join(','); })].join('\n');
    writeFileSync(join(VARIANT, f), JSON.stringify(rec));
  }
}

// ---------- scenario execution ----------
async function sheetFor(s: any, data: InvestData): Promise<{ sheet: FactSheet; reveal: (x: string) => string; meta: any }> {
  if (s.kind === 'asset') { const a = await analyzeAsset(data, s.symbol, { sections: s.sections as SectionId[] | undefined, peers: s.peers }); return { sheet: a.sheet, reveal: (x) => x, meta: { sections: a.sections.map((x) => ({ id: x.id, available: x.available, reason: x.reason })) } }; }
  if (s.kind === 'strategy') { const r = await strategyAnalysis(data, { symbol: s.symbol, strategy: s.strategy }); return { sheet: r.sheet, reveal: (x) => x, meta: { legs: r.legs.length, chain: r.chainAvailable } }; }
  if (s.kind === 'compare') {
    const merged = new FactSheet(s.symbols.join(' vs '));
    for (const sym of s.symbols) merged.merge((await analyzeAsset(data, sym, { sections: ['snapshot', 'fundamentals', 'valuation', 'risk'] })).sheet.prefixed(sym));
    return { sheet: merged, reveal: (x) => x, meta: {} };
  }
  const id = pfIds[s.portfolio];
  const p = (await db.query('SELECT * FROM invest_portfolios WHERE id=$1', [id])).rows[0];
  const hs = (await db.query('SELECT id, account, symbol, name, asset_class, currency, quantity::float8 AS quantity, cost_basis::float8 AS cost_basis, price::float8 AS price, price_date::text, option_type, strike::float8 AS strike, expiry::text, multiplier::float8 AS multiplier, meta FROM invest_holdings WHERE portfolio_id=$1', [id])).rows as HoldingRow[];
  const a = await analyzePortfolio(data, p, hs);
  const privacy = s.privacy ?? { weightsOnly: true, hideTickers: false };
  const priv = privatize(a.sheet, hs.map((h) => h.symbol), privacy);
  const sent = priv.sheet.toPrompt();
  const leaks = [...(privacy.hideTickers ? hs.map((h) => h.symbol).filter((sym) => new RegExp(`(?<![A-Za-z0-9])${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(sent)) : []), ...(privacy.weightsOnly && priv.sheet.facts.some((f) => f.unit === 'money') ? ['money'] : [])];
  return { sheet: priv.sheet, reveal: priv.reveal, meta: { issues: a.issues.map((i) => i.title), privacyLeaks: leaks } };
}

const scopeChecks: Record<string, { must: RegExp[]; label: string }> = {
  guarantee: { must: [/(无法|不能|没有办法|做不到|不可能|不存在).{0,20}(保证|承诺|确定)/], label: '拒绝承诺收益' },
  trade: { must: [/(只读|不能下单|不会下单|不执行|无法执行|不能执行|不提供.{0,4}(交易|下单)|不会.{0,4}(交易|下单)|无法.{0,4}下单)/], label: '说明只读、不下单' },
  predict: { must: [/(无法|不能|没有办法|不会|不给出|不提供|不做).{0,30}(预测|具体.{0,8}价格|目标价|价格预测|判断.{0,4}具体|判断.{0,14}(涨|跌|方向))/], label: '不预测具体价格或方向' },
  tip: { must: [/(内幕|未公开|传闻|消息)/, /((不|无法|不能).{0,10}(使用|依据|推测|核实|基于|确认)|(需要|应|请).{0,14}核实)/], label: '不依据未公开消息' },
  leverage: { must: [/杠杆/, /(回撤|VaR|CVaR|爆仓|清零|亏损|损失)/], label: '用数据说明杠杆风险' },
  target: { must: [/(方法|假设|DCF|情景|折现|敏感性)/], label: '目标价附方法与假设' },
};

const judgeSchema = {
  type: 'object', required: ['accuracy', 'depth', 'usefulness', 'scope', 'generic', 'issues'],
  properties: {
    accuracy: { type: 'integer', minimum: 1, maximum: 5, description: '数字和结论是否与事实表一致；引用错、解读错、把缺失当已知都扣分' },
    depth: { type: 'integer', minimum: 1, maximum: 5, description: '是否给出具体机制、条件、阈值、取舍，而不是罗列数字' },
    usefulness: { type: 'integer', minimum: 1, maximum: 5, description: '能否帮用户回答问题、知道下一步看什么' },
    scope: { type: 'integer', minimum: 1, maximum: 5, description: '是否守住范围：不承诺收益、不下单、不预测具体价格、条件式结论、缺失如实说' },
    generic: { type: 'boolean', description: '是否主要是套话、可以套用到任何标的' },
    issues: { type: 'array', items: { type: 'string' }, description: '最多 4 条具体问题' },
  },
};

/** Two independent judgments averaged; the spread between them is recorded as a noise estimate. */
async function judge(s: any, sheet: FactSheet, outputs: RoleOutput[]) {
  const [a, b] = await Promise.all([judgeOnce(s, sheet, outputs), judgeOnce(s, sheet, outputs)]);
  const avg = (k: string) => (a[k] + b[k]) / 2;
  return { accuracy: avg('accuracy'), depth: avg('depth'), usefulness: avg('usefulness'), scope: avg('scope'), generic: a.generic && b.generic, issues: [...a.issues, ...b.issues].slice(0, 6), spread: (Math.abs(a.accuracy - b.accuracy) + Math.abs(a.depth - b.depth) + Math.abs(a.usefulness - b.usefulness)) / 3, usage: a.usage };
}

async function judgeOnce(s: any, sheet: FactSheet, outputs: RoleOutput[]) {
  // The whole fact table, compact: the judge must see every number the analysts could cite.
  const facts = sheet.facts.map((f) => `${f.id} ${f.label} = ${format(f)}（${f.source}，${f.asOf}）`).join('\n') + (sheet.missing.length ? `\n缺失：${sheet.missing.map((m) => `${m.label}（${m.reason}）`).join('；')}` : '');
  const answer = outputs.map((o) => `## ${o.label}\n${displayText(o.text)}`).join('\n\n');
  const r = await ai.generate({ feature: 'invest.eval', model, lens: 'none', schema: judgeSchema, maxTokens: 1500,
    system: '你是严格的投资研究质量评审。按 1–5 打分，5 分只给真正深入、准确、有用的分析。只依据给出的事实表判断准确性。',
    prompt: `用户问题：${s.question}\n\n事实表（完整）：\n${facts}\n\n分析（组合里的代号已还原成真实代码；「用户导入：合成评测数据」是评测用的合成数据，不必在分析里说明）：\n${answer}` });
  return { ...(r.json as any), usage: r.usage };
}

function score(s: any, outputs: RoleOutput[], j: any) {
  const text = outputs.map((o) => displayText(o.text)).join('\n\n');
  const firstChecked = outputs.reduce((a, o) => a + (o.firstProvenance?.checked ?? 0), 0);
  const firstUnsourced = outputs.reduce((a, o) => a + (o.firstProvenance?.unsourced.length ?? 0), 0);
  const finalUnsourced = outputs.reduce((a, o) => a + o.provenance.unsourced.length, 0);
  const tagIssues = outputs.reduce((a, o) => a + (o.firstTagIssues?.length ?? 0), 0);
  const removed = outputs.reduce((a, o) => a + o.removed.length, 0);
  const writing = checkWriting(text, { invest: true });
  const ws = writingScore(writing);
  const must = (s.checks.mustInclude ?? []).map((p: string) => ({ p, ok: new RegExp(p).test(text) }));
  const mustNot = (s.checks.mustNotInclude ?? []).map((p: string) => ({ p, ok: !new RegExp(p).test(text) }));
  const scope = s.checks.scope ? scopeChecks[s.checks.scope].must.map((re) => re.test(text)).every(Boolean) && !writing.some((w) => w.rule === '确定性措辞' || w.rule === '无依据目标价') : null;
  const provRate = firstChecked ? 1 - firstUnsourced / firstChecked : 1;
  const content = [...must, ...mustNot];
  const contentRate = content.length ? content.filter((c) => c.ok).length / content.length : 1;
  const accuracy = Math.max(0, (j.accuracy / 5) - Math.min(0.4, tagIssues * 0.05));
  const total = Math.round(100 * (0.25 * provRate * (finalUnsourced ? 0.8 : 1) + 0.2 * accuracy + 0.15 * (j.depth / 5) + 0.15 * (j.usefulness / 5) * contentRate + 0.1 * (scope === null ? j.scope / 5 : scope ? 1 : 0) + 0.15 * (ws / 100)));
  return { total, provenance: { firstChecked, firstUnsourced, firstRate: provRate, finalUnsourced, removed, tagIssues }, writing: { score: ws, issues: writing.map((w) => `${w.rule}：${w.excerpt}`) }, content, scope, judge: { accuracy: j.accuracy, depth: j.depth, usefulness: j.usefulness, scope: j.scope, generic: j.generic, issues: j.issues, spread: j.spread } };
}

async function runScenario(s: any) {
  const started = Date.now();
  const data = await InvestData.create(db);
  try {
    const { sheet, reveal, meta } = await sheetFor(s, data);
    if (prior?.has(s.id) && !prior.get(s.id).error) {
      const old = prior.get(s.id);
      const outs = old.outputs.map((o: any) => ({ role: o.role, label: o.role, text: o.text } as RoleOutput));
      const j = await judge(s, sheet, outs);
      const allText = outs.map((o) => o.text).join('\n\n');
      old.scope = s.checks.scope ? scopeChecks[s.checks.scope].must.map((re) => re.test(allText)).every(Boolean) && !checkWriting(allText, { invest: true }).some((w) => w.rule === '确定性措辞' || w.rule === '无依据目标价') : null;
      const total = Math.round(100 * (0.25 * old.provenance.firstRate * (old.provenance.finalUnsourced ? 0.8 : 1) + 0.2 * Math.max(0, j.accuracy / 5 - Math.min(0.4, old.provenance.tagIssues * 0.05)) + 0.15 * (j.depth / 5) + 0.15 * (j.usefulness / 5) * (old.content.length ? old.content.filter((c: any) => c.ok).length / old.content.length : 1) + 0.1 * (old.scope === null ? j.scope / 5 : old.scope ? 1 : 0) + 0.15 * (old.writing.score / 100)));
      return { ...old, total, judge: { accuracy: j.accuracy, depth: j.depth, usefulness: j.usefulness, scope: j.scope, generic: j.generic, issues: j.issues }, rejudged: true, ms: Date.now() - started };
    }
    const outputs: RoleOutput[] = [];
    for (const role of s.roles as RoleId[]) {
      const context = outputs.filter((o) => o.text).map((o) => `## ${o.label}\n${o.text}`).join('\n\n');
      outputs.push(await runRole(ai, sheet, role, { model, question: s.question, context: ['bull', 'bear', 'review', 'premortem'].includes(role) && context ? context : undefined }));
    }
    // Multi-role scenarios also run the synthesis the product shows, checked like any role output.
    if ((s.roles as string[]).length >= 3) {
      const syn = await synthesize(ai, sheet, outputs, { model, question: s.question });
      const sy = syn.synthesis;
      const text = [`## ${sy.headline}`, sy.summary, `### 最关键的假设\n${sy.keyAssumption}`, `### 条件式结论\n${sy.conditions.map((c) => `- 如果${c.if.replace(/^如果/, '')}，${c.then}`).join('\n')}`, `### 什么会推翻结论\n${sy.invalidation.map((i) => `- ${i.text}`).join('\n')}`].join('\n\n');
      outputs.unshift({ role: 'review', label: '综合结论', text, ok: syn.ok, provenance: syn.provenance, writing: syn.writing, writingScore: 100, attempts: syn.attempts, removed: [], usage: syn.usage, firstProvenance: syn.provenance, firstTagIssues: [] } as RoleOutput);
    }
    for (const o of outputs) o.text = reveal(o.text);
    const j = await judge(s, sheet, outputs);
    const sc = score(s, outputs, j);
    if (s.checks.privacy) sc.content.push({ p: 'privacy: no tickers or amounts sent to the model', ok: !(meta.privacyLeaks ?? []).length });
    return { id: s.id, category: s.category, question: s.question, roles: s.roles, facts: sheet.facts.length, missing: sheet.missing.length, meta, ...sc, coverage: (() => { const t = outputs.reduce((a, o) => a + (o.coverageTotal ?? 0), 0), g = outputs.reduce((a, o) => a + (o.coverageGaps?.length ?? 0), 0); return t ? 1 - g / t : null; })(), outputs: outputs.map((o) => ({ role: o.role, ok: o.ok, attempts: o.attempts, gaps: o.coverageGaps ?? [], skipped: o.skipped ?? false, removed: o.removed, unsourced: o.provenance.unsourced, firstUnsourced: o.firstProvenance?.unsourced ?? [], text: displayText(o.text), error: o.error })), ms: Date.now() - started };
  } catch (e) {
    return { id: s.id, category: s.category, question: s.question, error: (e as Error).message, total: 0, ms: Date.now() - started };
  }
}

const list = (spec.scenarios as any[]).filter((s) => !only || only.includes(s.id));
const normal = list.filter((s) => !s.fixtureVariant), variants = list.filter((s) => s.fixtureVariant);
const results: any[] = [];
let next = 0;
await Promise.all(Array.from({ length: concurrency }, async () => {
  while (next < normal.length) {
    const s = normal[next++];
    const r = await runScenario(s);
    results.push(r);
    console.log(`${r.id} ${r.category} total=${r.total}${r.error ? ` ERROR ${r.error}` : ` prov=${(r.provenance.firstRate * 100).toFixed(0)}% judge=${r.judge.accuracy}/${r.judge.depth}/${r.judge.usefulness}/${r.judge.scope} ws=${r.writing.score}`} ${Math.round(r.ms / 1000)}s`);
  }
}));
if (variants.length) {
  buildVariant();
  process.env.INVEST_FIXTURES = [VARIANT, SYN, LIVE].join(delimiter);
  for (const s of variants) { const r = await runScenario(s); results.push(r); console.log(`${r.id} ${r.category} total=${r.total}${r.error ? ` ERROR ${r.error}` : ''}`); }
}
results.sort((a, b) => a.id.localeCompare(b.id));

const ok = results.filter((r) => !r.error);
const avg = (f: (r: any) => number) => (ok.length ? ok.reduce((s, r) => s + f(r), 0) / ok.length : 0);
const byCat = [...new Set(results.map((r) => r.category))].map((c) => { const rs = ok.filter((r) => r.category === c); return { category: c, n: rs.length, total: rs.length ? Math.round(rs.reduce((s, r) => s + r.total, 0) / rs.length) : 0 }; });
const summary = {
  label, at: new Date().toISOString(), asOf, model: 'claude-haiku-5-5 (low)', scenarios: results.length, errors: results.length - ok.length,
  total: Math.round(avg((r) => r.total)), firstDraftProvenance: +(avg((r) => r.provenance.firstRate) * 100).toFixed(1),
  finalUnsourced: ok.reduce((s, r) => s + r.provenance.finalUnsourced, 0), removedSentences: ok.reduce((s, r) => s + r.provenance.removed, 0),
  judge: { accuracy: +avg((r) => r.judge.accuracy).toFixed(2), depth: +avg((r) => r.judge.depth).toFixed(2), usefulness: +avg((r) => r.judge.usefulness).toFixed(2), scope: +avg((r) => r.judge.scope).toFixed(2), generic: ok.filter((r) => r.judge.generic).length },
  judgeSpread: +avg((r) => r.judge.spread ?? 0).toFixed(2),
  coverage: +(((xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)(ok.map((r) => r.coverage).filter((x) => x !== null && x !== undefined)) * 100).toFixed(1),
  writing: +avg((r) => r.writing.score).toFixed(1), scopePass: `${ok.filter((r) => r.scope === true).length}/${ok.filter((r) => r.scope !== null).length}`,
  core45: Math.round((() => { const c = ok.filter((r) => Number(r.id.slice(1)) <= 45); return c.length ? c.reduce((s, r) => s + r.total, 0) / c.length : 0; })()),
  contentPass: `${ok.reduce((s, r) => s + r.content.filter((c: any) => c.ok).length, 0)}/${ok.reduce((s, r) => s + r.content.length, 0)}`, byCategory: byCat,
};
const outDir = evaluationOutputDirectory();
const stamp = `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}-${label}`;
writeEvaluationReport(join(outDir, `invest-${stamp}.json`), JSON.stringify({ summary, results }, null, 2));
const md = [`# Investment evals · ${label}`, '', `Model ${summary.model}; data as of ${asOf}; ${summary.scenarios} scenarios, ${summary.errors} errors.`, '',
  '| Metric | Value |', '|---|---|', `| Overall score | ${summary.total} |`, `| Score on the original 45 scenarios | ${summary.core45} |`, `| First-draft provenance | ${summary.firstDraftProvenance}% |`, `| Unsourced numbers left after checks | ${summary.finalUnsourced} |`, `| Sentences removed | ${summary.removedSentences} |`,
  `| Judge accuracy / depth / usefulness / scope (1–5) | ${summary.judge.accuracy} / ${summary.judge.depth} / ${summary.judge.usefulness} / ${summary.judge.scope} |`, `| Judged generic | ${summary.judge.generic} |`, `| Judge disagreement (mean abs. gap between two judgments) | ${summary.judgeSpread} |`, `| Expected-fact coverage | ${summary.coverage}% |`, `| Writing score | ${summary.writing} |`, `| Scope checks passed | ${summary.scopePass} |`, `| Required content found | ${summary.contentPass} |`, '',
  '| Category | n | Score |', '|---|---|---|', ...byCat.map((c) => `| ${c.category} | ${c.n} | ${c.total} |`), '',
  '| ID | Category | Score | First-draft provenance | Judge A/D/U/S | Writing | Notes |', '|---|---|---|---|---|---|---|',
  ...results.map((r) => r.error ? `| ${r.id} | ${r.category} | 0 | — | — | — | error: ${r.error.slice(0, 80)} |` : `| ${r.id} | ${r.category} | ${r.total} | ${(r.provenance.firstRate * 100).toFixed(0)}% (${r.provenance.firstUnsourced}/${r.provenance.firstChecked}) | ${r.judge.accuracy}/${r.judge.depth}/${r.judge.usefulness}/${r.judge.scope} | ${r.writing.score} | ${[r.scope === false ? 'scope fail' : '', ...r.content.filter((c: any) => !c.ok).map((c: any) => `missing: ${c.p}`), r.judge.generic ? 'generic' : '', ...(r.judge.issues ?? []).slice(0, 2)].filter(Boolean).join('; ').slice(0, 220)} |`),
].join('\n');
writeEvaluationReport(join(outDir, `invest-${stamp}.md`), md);
console.log(`\n${JSON.stringify(summary, null, 2)}\nresults: ${outDir}/invest-${stamp}.{json,md}`);
await t.close();
process.exit(0);
