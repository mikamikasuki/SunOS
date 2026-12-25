/** Thesis tracker: a thesis, its evidence, and machine-checkable conditions that would prove it wrong. */
import { one, rows, tx, type Db, type Queryable } from '../../db.js';
import { analyzeAsset, sectionsFor, type SectionId } from './analysis/asset.js';
import { classify, InvestData } from './data.js';
import { format, type Fact } from './facts.js';
import { nowDate } from './clock.js';
import { HttpError } from '../../http.js';

export interface Condition { id: string; text: string; factLabel?: string; op?: '<' | '>' | '<=' | '>='; value?: number }
export interface ThesisRow { id: string; map_id: string | null; symbol: string; title: string; thesis: string; evidence: string[]; conditions: Condition[]; status: 'active' | 'broken' | 'closed'; checks: any[]; last_checked_at: string | null; created_at: string; updated_at: string }

export const toThesis = (t: ThesisRow) => ({ id: t.id, mapId: t.map_id, symbol: t.symbol, title: t.title, thesis: t.thesis, evidence: t.evidence, conditions: t.conditions, status: t.status, checks: t.checks, lastCheckedAt: t.last_checked_at, createdAt: t.created_at });

const cmp = (a: number, op: Condition['op'], b: number) => (op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : a >= b);

/** Find the fact a condition refers to: exact label first, then the unique label containing it. */
export function findFact(facts: readonly Fact[], label: string) {
  const exact = facts.find((f) => f.label === label);
  if (exact) return exact;
  const loose = facts.filter((f) => f.label.includes(label) || label.includes(f.label));
  return loose.length === 1 ? loose[0] : null;
}

/** The condition editor accepts percent numbers, including fractional percentages such as 0.5%. */
function comparable(f: Fact, v: number) {
  return f.unit === 'pct' || f.unit === 'pp' ? v / 100 : v;
}

export function evaluate(conditions: readonly Condition[], facts: readonly Fact[]) {
  return conditions.map((c) => {
    if (!c.factLabel || !c.op || c.value === undefined) return { id: c.id, text: c.text, state: 'manual' as const, detail: '需要人工判断' };
    const f = findFact(facts, c.factLabel);
    if (!f) return { id: c.id, text: c.text, state: 'unknown' as const, detail: `本次分析没有「${c.factLabel}」这项数据` };
    const target = comparable(f, c.value);
    const hit = cmp(f.value, c.op, target);
    return { id: c.id, text: c.text, state: hit ? ('triggered' as const) : ('ok' as const), current: f.value, display: format(f), source: f.source, asOf: f.asOf, detail: `${f.label} 当前 ${format(f)}，条件 ${c.op} ${format({ ...f, value: target })}` };
  });
}

export function checkThesis(db: Db, data: InvestData, id: string) {
  return checkThesisOnce(db, data, id);
}

export type ThesisCheckResult = Awaited<ReturnType<typeof checkThesis>>;

async function checkThesisOnce(db: Db, data: InvestData, id: string) {
  const prepared = await prepareThesisCheck(db, data, id);
  return prepared ? tx(db, prepared.commit) : null;
}

/** Fetch market facts outside a transaction; commit the check with a caller's result receipt. */
export async function prepareThesisCheck(db: Db, data: InvestData, id: string) {
  const t = await one<ThesisRow>(db, 'SELECT * FROM invest_theses WHERE id=$1', [id]);
  if (!t) return null;
  const asset = classify(t.symbol);
  // Only compute the sections the conditions need (all applicable ones if any label is ambiguous).
  const sections = sectionsFor[asset.type] as SectionId[];
  const analysis = await analyzeAsset(data, t.symbol, { sections, shareRatios: data.shareRatios() });
  return { commit: async (c: Queryable) => {
    const current = await one<ThesisRow>(c, 'SELECT * FROM invest_theses WHERE id=$1 FOR UPDATE', [id]);
    if (!current) return null;
    if (current.symbol !== t.symbol) throw new HttpError(409, 'THESIS_CHANGED', '论点标的已变化，请重新检查');
    if (!Array.isArray(current.checks)) throw new HttpError(400, 'THESIS_HISTORY', '检查历史格式不完整，原记录未改动');
    const results = evaluate(current.conditions, analysis.sheet.facts);
    const triggered = results.filter((r) => r.state === 'triggered');
    const check = { at: nowDate().toISOString(), asOf: analysis.asOf, results };
    const status = current.status === 'closed' ? 'closed' : triggered.length ? 'broken' : 'active';
    const checks = [check, ...current.checks];
    const saved = await one<ThesisRow>(c, 'UPDATE invest_theses SET checks=$2, status=$3, last_checked_at=now(), updated_at=now() WHERE id=$1 RETURNING *', [id, JSON.stringify(checks), status]);
    if (triggered.length && current.status === 'active') await c.query("INSERT INTO inbox_items(title,body,source) VALUES ($1,$2,'system')", [`论点「${current.title}」的证伪条件被触发`, triggered.map((r) => `- ${r.text}：${r.detail}`).join('\n')]);
    return { thesis: toThesis(saved!), check };
  } };
}

export async function listTheses(db: Db, filter: { mapId?: string; symbol?: string } = {}) {
  const where: string[] = [], params: unknown[] = [];
  if (filter.mapId) { params.push(filter.mapId); where.push(`map_id=$${params.length}`); }
  if (filter.symbol) { params.push(filter.symbol.toUpperCase()); where.push(`upper(symbol)=$${params.length}`); }
  return (await rows<ThesisRow>(db, `SELECT * FROM invest_theses ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`, params)).map(toThesis);
}
