/**
 * The red 「反面教材：力工思维推演」 card of a map (thinking/labor-mindset.ts), built from what the map already knows. It
 * runs once during generation (after the life overview; alongside the branches of an exploration map) and again on
 * request. The result is kept in maps.meta.laborMindset: the simulation plus its evidence list, or
 * { status: 'failed', error } when generation could not produce one (the map itself still finishes).
 */
import { z } from 'zod';
import type { AiService, ModelRef } from '../ai/index.js';
import { one, type Db } from '../db.js';
import { HttpError, modelRef, notFound, parse } from '../http.js';
import { simulateLaborMindset } from '../thinking/labor-mindset.js';
import { mapQuestion } from './first-principles.js';
import { mapEvidence } from './two-paths.js';

const running = new Set<string>();

async function save(db: Db, id: string, value: unknown) {
  await db.query("UPDATE maps SET meta = jsonb_set(meta, '{laborMindset}', $2::jsonb), updated_at = updated_at WHERE id=$1", [id, JSON.stringify(value)]);
}

/** Runs the simulation for one map and stores it; throws on failure. */
export async function mapLaborMindset(db: Db, ai: AiService, id: string, model?: ModelRef | null) {
  const map = await one<any>(db, 'SELECT id, title, description, kind, meta FROM maps WHERE id=$1', [id]);
  if (!map) throw notFound('地图');
  if (map.kind === 'invest' || map.kind === 'mind') throw new HttpError(400, 'LABOR_MINDSET_UNSUPPORTED', '这类地图没有要做的选择，不做力工思维推演');
  if (running.has(id)) throw new HttpError(409, 'LABOR_MINDSET_RUNNING', '正在推演，请稍候');
  running.add(id);
  try {
    const root = await one<{ notes: string }>(db, 'SELECT notes FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [id]);
    const { topic, context } = mapQuestion(map, root?.notes ?? '');
    const evidence = mapEvidence(map.meta ?? {});
    const { usage: _usage, ...result } = await simulateLaborMindset(ai, { question: topic, context, evidence, feature: map.kind === 'life' ? 'maps.plan' : 'maps', model });
    const value = { ...result, evidenceList: evidence };
    await save(db, id, value);
    return value;
  } catch (error) {
    if ((error as { code?: string }).code === 'LABOR_MINDSET_INVALID') throw new HttpError(502, 'LABOR_MINDSET_INVALID', (error as Error).message);
    throw error;
  } finally { running.delete(id); }
}

/** The generation step: never throws, so the map finishes either way; a failure is kept for the card to show. */
export async function generationLaborMindset(db: Db, ai: AiService, id: string, model?: ModelRef | null) {
  const done = await one(db, "SELECT 1 FROM maps WHERE id=$1 AND meta->'laborMindset' ? 'choice'", [id]);
  if (done) return;
  try { await mapLaborMindset(db, ai, id, model); }
  catch (error) { await save(db, id, { status: 'failed', error: (error as Error).message.slice(0, 300), at: new Date().toISOString() }).catch(() => undefined); }
}

export async function runMapLaborMindset(db: Db, ai: AiService, id: string, body: unknown) {
  const { model } = parse(z.object({ model: modelRef.nullable().optional() }), body ?? {});
  return mapLaborMindset(db, ai, id, model);
}
