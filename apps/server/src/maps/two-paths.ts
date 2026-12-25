/**
 * The 「两条路」 card of a map: the conventional path against the 孙学 path for the decision the map is about
 * (thinking/two-paths.ts), using what the map already knows. The result is kept in maps.meta.twoPaths.
 */
import { z } from 'zod';
import type { AiService } from '../ai/index.js';
import { one, type Db } from '../db.js';
import { HttpError, modelRef, notFound, parse } from '../http.js';
import { compareTwoPaths } from '../thinking/two-paths.js';
import { mapQuestion } from './first-principles.js';

const running = new Set<string>();

/** Hard data and tested claims from the map's field research, as numbered evidence the comparison may cite. */
export function mapEvidence(meta: Record<string, any>): string[] {
  const reality = meta.reality ?? {};
  const out: string[] = [];
  for (const s of Array.isArray(reality.signals) ? reality.signals.slice(0, 8) : []) if (s?.metric) out.push(`${s.metric}：${s.value ?? ''}（${s.source ?? '来源不明'}${s.date ? `，${s.date}` : ''}）`);
  for (const b of Array.isArray(reality.beliefs) ? reality.beliefs.slice(0, 6) : []) if (b?.belief) out.push(`常见说法「${b.belief}」经检验：${b.verdict ?? ''}${b.evidence ? `（${String(b.evidence).slice(0, 160)}）` : ''}`);
  const base = reality.adjudication?.baseRate;
  if (base?.referenceClass) out.push(`同类整体：${base.referenceClass} ${base.rate ?? ''}（${base.source ?? ''}）`);
  return out;
}

export async function runMapTwoPaths(db: Db, ai: AiService, id: string, body: unknown) {
  const { model } = parse(z.object({ model: modelRef.nullable().optional() }), body ?? {});
  const map = await one<any>(db, 'SELECT id, title, description, kind, meta FROM maps WHERE id=$1', [id]);
  if (!map) throw notFound('地图');
  if (map.kind === 'invest' || map.kind === 'mind') throw new HttpError(400, 'TWO_PATHS_UNSUPPORTED', '这类地图没有要做的选择，不做两条路对比');
  if (running.has(id)) throw new HttpError(409, 'TWO_PATHS_RUNNING', '正在对比，请稍候');
  running.add(id);
  try {
    const root = await one<{ notes: string }>(db, 'SELECT notes FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [id]);
    const { topic, context } = mapQuestion(map, root?.notes ?? '');
    const evidence = mapEvidence(map.meta ?? {});
    const result = await compareTwoPaths(ai, { question: topic, context, evidence, feature: 'maps.firstPrinciples', model });
    const value = { ...result, evidenceList: evidence };
    await db.query("UPDATE maps SET meta = jsonb_set(meta, '{twoPaths}', $2::jsonb), updated_at = updated_at WHERE id=$1", [id, JSON.stringify(value)]);
    return value;
  } catch (error) {
    if ((error as { code?: string }).code === 'TWO_PATHS_UNFAIR') throw new HttpError(502, 'TWO_PATHS_UNFAIR', (error as Error).message);
    throw error;
  } finally { running.delete(id); }
}
