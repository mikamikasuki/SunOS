/**
 * Live check for the first-principles agent's 多学科透视 (lenses), 本质拆解 (essence) and 回到需求 (backToNeed) on Haiku 5.5
 * low through the Claude CLI provider, in an isolated throwaway database. Four questions, each with a two- or three-sentence
 * situation. For each run it prints: seconds, model calls, lenses kept and raw lenses given (raw JSON captured by wrapping
 * generate), distinct and catalogue disciplines, dropped lenses and why, cross-links kept and raw, ledger and effects counts,
 * misapplied flags, the Markdown length, the theories used, the essence layers and chain (kept and raw), whether the chain is
 * connected, the core sentence, the essence flag and whether backToNeed exists with its plan length. The Markdown of the
 * first question is printed in full. Totals at the end.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/thinking/first-principles-lenses.ts
 */
import { setupTestApp } from '../../tests/server/helpers.js';
import { analyzeFirstPrinciples, firstPrinciplesMarkdown, type FirstPrinciples } from '../../apps/server/src/thinking/first-principles.js';
import { disciplines, findTheory } from '../../apps/server/src/thinking/theories.js';

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };

const questions = [
  { id: 'Q1', topic: '要不要读美国一所州立大学的在线 PhD', context: '我在职，35 岁，做数据分析工作。这个在线博士大约需要四年，学费和时间都要自己承担。我想弄清楚它对职业和收入到底值不值。' },
  { id: 'Q2', topic: '28 岁用全部积蓄 60 万付首付买房', context: '我 28 岁，单身，全部积蓄 60 万元，打算全部用作首付买一套房。我的月收入约一万五，房贷每月还款压力不小。' },
  { id: 'Q3', topic: '辞职开一家奶茶店', context: '我现在月薪 9000 元，存款 6 万元。想辞职开一家奶茶店，店面和设备估计要 10 万以上。我想先想清楚值不值得做。' },
  { id: 'Q4', topic: '35 岁程序员转管理还是继续做技术', context: '我是 35 岁的程序员，做了十多年技术。现在可以转向管理岗位，也可以继续做高级技术专家。两条路的收入和成长空间都不一样，我在犹豫。' },
];

type Kind = 'decompose' | 'scout' | 'lenses' | 'essence' | 'rebuild' | 'weigh' | 'review' | 'laws' | 'chat';
/** The agent call a generate request is, by its schema (same detection as the tests). */
const kindOf = (schema: any): Kind => {
  const p = schema?.properties ?? {};
  if ('candidates' in p) return 'scout';
  if ('layers' in p && 'chain' in p) return 'essence';
  if ('fundamentals' in p) return 'decompose';
  if ('lenses' in p && 'crossLinks' in p) return 'lenses';
  // Spec change 2026-11-18: 权衡与回到需求 is a separate 'weigh' call.
  if ('backToNeed' in p && !('rebuild' in p)) return 'weigh';
  if ('rebuild' in p) return 'rebuild';
  if ('downgrade' in p) return 'review';
  if ('checks' in p) return 'laws';
  return 'chat';
};

const t = await setupTestApp({ prefix: 'sunos_evalfplenses' });
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);

// Capture the calls made and the raw JSON per kind, for the question being run.
const ai = t.ctx.ai as any;
const original = ai.generate.bind(ai);
let calls = 0;
let raw: Record<string, any[]> = {};
// Retries: a call of the same kind right after a failed call of that kind. failedStage: the kind of the last failed call.
let retries = 0;
let prevKind: Kind | null = null;
let prevFailed = false;
let failedStage: string | null = null;
// Rebuild attempts for the question being run, and whether the slim last attempt (no premortem, no estimate) was used.
let rebuildAttempts = 0;
let slimUsed = false;
ai.generate = async (request: any) => {
  const kind = kindOf(request.schema);
  if (prevFailed && prevKind === kind) retries++;
  if (kind === 'rebuild') { rebuildAttempts++; if (!('premortem' in request.schema.properties)) slimUsed = true; }
  calls++;
  try {
    const r = await original(request);
    (raw[kind] ??= []).push(r.json);
    prevKind = kind; prevFailed = false;
    return r;
  } catch (error) {
    prevKind = kind; prevFailed = true; failedStage = kind;
    throw error;
  }
};

const MISAPPLIED = '审查认为这条理论用得不准';

/** Why each raw lens was dropped, mirroring the code's checks: application, then citation, then discipline or theory. */
function dropReasons(lensesRaw: any[], fp: FirstPrinciples) {
  const ground = new Set([...fp.fundamentals.map((f) => f.id), ...fp.quantities.map((q) => q.name)]);
  const reasons: Record<string, number> = {};
  for (const x of lensesRaw) {
    const theory = String(x?.theory ?? '').trim();
    const uses = (Array.isArray(x?.uses) ? x.uses : []).map((u: unknown) => String(u).trim()).filter((u: string) => ground.has(u));
    let why: string | null = null;
    if (!theory) why = 'no theory';
    else if (!String(x?.application ?? '').trim()) why = 'no application';
    else if (!uses.length) why = 'no citation';
    else if (!findTheory(theory) && !disciplines.includes(x?.discipline)) why = 'unknown discipline/theory';
    if (why) reasons[why] = (reasons[why] ?? 0) + 1;
  }
  return reasons;
}

/** Raw lenses that pass every check the code makes but are not in the kept list (matched by canonical theory name). */
function unexplainedLenses(lensesRaw: any[], fp: FirstPrinciples): any[] {
  const ground = new Set([...fp.fundamentals.map((f) => f.id), ...fp.quantities.map((q) => q.name)]);
  const keptNames = (fp.lenses ?? []).map((l) => l.theory);
  return lensesRaw.filter((x) => {
    const theory = String(x?.theory ?? '').trim();
    const uses = (Array.isArray(x?.uses) ? x.uses : []).map((u: unknown) => String(u).trim()).filter((u: string) => ground.has(u));
    if (!theory || !String(x?.application ?? '').trim() || !uses.length) return false;
    if (!findTheory(theory) && !disciplines.includes(x?.discipline)) return false;
    const canonical = findTheory(theory)?.name ?? theory;
    const i = keptNames.indexOf(canonical);
    if (i >= 0) { keptNames.splice(i, 1); return false; }
    return true;
  });
}

interface Row {
  id: string; ok: boolean; error?: string; seconds: number; calls: number;
  rebuildAttempts: number; slimUsed: boolean; unexplained: string[];
  lensesKept: number; lensesRaw: number; distinctDisciplines: number; inCatalog: number; dropped: Record<string, number>;
  crossKept: number; crossRaw: number; ledgerOptions: number; pros: number; cons: number; effects: number; misapplied: number;
  retries: number; stage: string | null;
  scoutCands: number; scoutOutside: number; scoutDropped: number; scoutLenses: number;
  mdChars: number; theories: string[]; essenceLayers: number; chainKept: number; chainRaw: number; chainConnected: boolean;
  core: string; essenceFlagged: boolean; backToNeed: boolean; planLength: number; planRaw: number; markdown: string;
}
const rows: Row[] = [];

try {
  let printedMarkdown = false;
  for (const [, q] of questions.entries()) {
    calls = 0;
    raw = {};
    retries = 0; prevKind = null; prevFailed = false; failedStage = null; rebuildAttempts = 0; slimUsed = false;
    const started = Date.now();
    console.log(`\n=== ${q.id}: ${q.topic} ===`);
    try {
      const fp = await analyzeFirstPrinciples(t.ctx.ai, { topic: q.topic, context: q.context, feature: 'eval.firstPrinciplesLenses', model });
      const seconds = (Date.now() - started) / 1000;
      const lensesRaw: any[] = raw.lenses?.[0]?.lenses ?? [];
      const crossRaw: any[] = raw.lenses?.[0]?.crossLinks ?? [];
      const lenses = fp.lenses ?? [];
      const dropped = dropReasons(lensesRaw, fp);
      const otherDropped = lensesRaw.length - lenses.length - Object.values(dropped).reduce((a, b) => a + b, 0);
      if (otherDropped > 0) dropped.other = otherDropped;
      const essenceRaw = raw.essence?.[0] ?? {};
      const chainRaw: any[] = Array.isArray(essenceRaw.chain) ? essenceRaw.chain : [];
      const chain = fp.essence?.chain ?? [];
      // Connected under the any-order rule: every lens id that starts a link is reached from a fact through kept links.
      const isLensId = (id: string) => /^L\d+$/.test(id);
      const reachedFromFact = new Set<string>();
      for (let changed = true; changed;) {
        changed = false;
        for (const c of chain) if ((!isLensId(c.from) || reachedFromFact.has(c.from)) && !reachedFromFact.has(c.to)) { reachedFromFact.add(c.to); changed = true; }
      }
      const connected = chain.length > 0 && chain.every((c) => !isLensId(c.from) || reachedFromFact.has(c.from));
      const ledger = fp.ledger ?? [];
      const row: Row = {
        id: q.id, ok: true, seconds, calls,
        lensesKept: lenses.length, lensesRaw: lensesRaw.length,
        distinctDisciplines: new Set(lenses.map((l) => l.discipline)).size,
        inCatalog: lenses.filter((l) => l.inCatalog).length, dropped,
        crossKept: (fp.crossLinks ?? []).length, crossRaw: crossRaw.length,
        ledgerOptions: ledger.length, pros: ledger.reduce((a, o) => a + o.pros.length, 0), cons: ledger.reduce((a, o) => a + o.cons.length, 0),
        effects: (fp.effects ?? []).length,
        misapplied: lenses.filter((l) => l.flagged?.startsWith(MISAPPLIED)).length,
        scoutCands: fp.scout?.candidates.length ?? 0,
        scoutOutside: fp.scout?.candidates.filter((c) => !c.inCatalog).length ?? 0,
        scoutDropped: fp.scout?.dropped ?? 0,
        scoutLenses: lenses.filter((l) => Boolean(l.origin)).length,
        mdChars: 0, theories: [...new Set(lenses.map((l) => l.theory))],
        essenceLayers: fp.essence?.layers.length ?? 0, chainKept: chain.length, chainRaw: chainRaw.length, chainConnected: connected,
        core: fp.essence?.core ?? '（无）', essenceFlagged: Boolean(fp.essence?.flagged),
        backToNeed: Boolean(fp.backToNeed), planLength: fp.backToNeed?.plan.length ?? 0,
        planRaw: Array.isArray(raw.weigh?.[0]?.backToNeed?.plan) ? raw.weigh[0].backToNeed.plan.length : 0,
        rebuildAttempts, slimUsed,
        unexplained: unexplainedLenses(lensesRaw, fp).map((x) => `raw id ${String(x?.id)}, theory 「${String(x?.theory)}」, discipline ${String(x?.discipline)}`),
        markdown: firstPrinciplesMarkdown(fp),
      };
      row.mdChars = row.markdown.length;
      rows.push({ ...row, retries, stage: null } as Row);
      console.log(`${q.id}: ${seconds.toFixed(1)}s, ${calls} model calls, retries ${retries}`);
      console.log(`  lenses kept ${row.lensesKept} / raw ${row.lensesRaw}; disciplines ${row.distinctDisciplines}; in catalogue ${row.inCatalog}/${row.lensesKept}`);
      console.log(`  dropped: ${Object.entries(dropped).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
      for (const u of row.unexplained) console.log(`  dropped lens detail (passes every check, not kept): ${u}`);
      console.log(`  rebuild calls ${row.rebuildAttempts}; slim last attempt used: ${row.slimUsed ? 'yes' : 'no'}`);
      console.log(`  crossLinks kept ${row.crossKept} / raw ${row.crossRaw}; ledger options ${row.ledgerOptions}, pros ${row.pros}, cons ${row.cons}; effects ${row.effects}`);
      console.log(`  scout candidates ${row.scoutCands} (outside catalogue ${row.scoutOutside}), dropped ${row.scoutDropped}; lenses using scouted outside theories ${row.scoutLenses}`);
      console.log(`  misapplied flags ${row.misapplied}; markdown ${row.mdChars} chars`);
      console.log(`  theories: ${row.theories.join('、') || '无'}`);
      console.log(`  essence: layers ${row.essenceLayers}; chain kept ${row.chainKept} / raw ${row.chainRaw}; connected ${connected ? 'yes' : 'no'}; flagged ${row.essenceFlagged ? 'yes' : 'no'}`);
      console.log(`  core: ${row.core}`);
      console.log(`  backToNeed: ${row.backToNeed ? `yes, plan ${row.planLength} (raw ${row.planRaw})` : 'no'}`);
      if (!printedMarkdown) { printedMarkdown = true; console.log(`\n----- Markdown of ${q.id} -----\n${row.markdown}\n----- end -----`); }
    } catch (error) {
      const seconds = (Date.now() - started) / 1000;
      rows.push({ id: q.id, ok: false, error: (error as Error).message, seconds, calls, retries, stage: failedStage, rebuildAttempts, slimUsed, unexplained: [] } as Row);
      console.log(`${q.id} threw after ${seconds.toFixed(1)}s at stage ${failedStage ?? 'unknown'} (model calls ${calls}, retries ${retries}): ${(error as Error).message}`);
    }
  }
} finally {
  await t.close();
}

const ok = rows.filter((r) => r.ok);
const sum = (f: (r: Row) => number) => ok.reduce((a, r) => a + f(r), 0);
console.log('\n=== totals ===');
console.log(`questions returned a result: ${ok.length}/${rows.length}`);
console.log(`retries total ${rows.reduce((a, r) => a + (r.retries ?? 0), 0)}; failed stages: ${rows.filter((r) => !r.ok).map((r) => `${r.id}:${r.stage ?? 'unknown'}`).join(', ') || 'none'}`);
console.log(`rebuild calls ${rows.reduce((a, r) => a + (r.rebuildAttempts ?? 0), 0)}; slim last attempt used in ${rows.filter((r) => r.slimUsed).map((r) => r.id).join(', ') || 'no question'}`);
console.log(`time ${sum((r) => r.seconds).toFixed(1)}s total; model calls ${sum((r) => r.calls)}`);
console.log(`lenses kept ${sum((r) => r.lensesKept)} / raw ${sum((r) => r.lensesRaw)}; in catalogue ${sum((r) => r.inCatalog)}`);
console.log(`dropped lenses by reason: ${JSON.stringify(ok.reduce<Record<string, number>>((acc, r) => { for (const [k, v] of Object.entries(r.dropped)) acc[k] = (acc[k] ?? 0) + v; return acc; }, {}))}`);
console.log(`crossLinks kept ${sum((r) => r.crossKept)} / raw ${sum((r) => r.crossRaw)}; ledger options ${sum((r) => r.ledgerOptions)}; pros ${sum((r) => r.pros)}; cons ${sum((r) => r.cons)}; effects ${sum((r) => r.effects)}`);
console.log(`misapplied flags ${sum((r) => r.misapplied)}; essence layers ${sum((r) => r.essenceLayers)}; essence chain kept ${sum((r) => r.chainKept)} / raw ${sum((r) => r.chainRaw)}`);
console.log(`essence present ${ok.filter((r) => r.essenceLayers > 0).length}/${ok.length}; essence flagged ${ok.filter((r) => r.essenceFlagged).length}; chain connected ${ok.filter((r) => r.chainConnected).length}/${ok.length}`);
console.log(`backToNeed present ${ok.filter((r) => r.backToNeed).length}/${ok.length}; plan items kept ${sum((r) => r.planLength)} / raw ${sum((r) => r.planRaw)}`);
console.log(`scout candidates ${sum((r) => r.scoutCands)} (outside catalogue ${sum((r) => r.scoutOutside)}), dropped ${sum((r) => r.scoutDropped)}; lenses using scouted outside theories ${sum((r) => r.scoutLenses)}`);
console.log(`markdown chars total ${sum((r) => r.mdChars)}`);
