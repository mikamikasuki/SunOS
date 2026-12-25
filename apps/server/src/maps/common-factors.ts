/**
 * 「你的地图之间的共同点」: runs thinking/common-factors.ts over the active knowledge and life maps (not invest or
 * mind maps) and keeps the latest result in settings so the maps page can show it without running the model again.
 */
import type { AiService, ModelRef } from '../ai/index.js';
import { one, rows, type Db } from '../db.js';
import { HttpError } from '../http.js';
import { dropDuplicates, findCommonFactors, mapText, type CommonFactors } from '../thinking/common-factors.js';

const KEY = 'common_factors';
let running = false;

export async function loadCommonFactors(db: Db): Promise<CommonFactors | null> {
  const row = await one<{ value: CommonFactors }>(db, 'SELECT value FROM settings WHERE key=$1', [KEY]);
  return row?.value ?? null;
}

export async function activeMapTexts(db: Db, limit = 8) {
  const maps = await rows<{ id: string; title: string; description: string; kind: string; meta: Record<string, any>; notes: string | null }>(db,
    `SELECT m.id, m.title, m.description, m.kind, m.meta, (SELECT n.notes FROM map_nodes n WHERE n.map_id=m.id AND n.parent_id IS NULL LIMIT 1) AS notes
     FROM maps m WHERE NOT m.archived AND m.kind IN ('knowledge','life') ORDER BY m.updated_at DESC LIMIT $1`, [limit]);
  return maps.map((m) => ({ id: m.id, title: m.title, text: mapText(m, m.notes ?? '') })).filter((m) => m.text.trim().length > 20);
}

/** `signal` and `quiet` serve the flow step: a scheduled run with too few maps returns an empty result without
 * replacing the stored one, instead of throwing. */
export async function runCommonFactors(db: Db, ai: AiService, model?: ModelRef | null, opts: { feature?: string; signal?: AbortSignal; quiet?: boolean } = {}): Promise<CommonFactors> {
  if (running) throw new HttpError(409, 'COMMON_RUNNING', '正在分析，请稍候');
  running = true;
  try {
    const maps = await activeMapTexts(db);
    // Counted after near-copies are left out, the same way the analysis counts them.
    if (dropDuplicates(maps.map((m) => ({ ...m, text: m.text.slice(0, 2500) }))).kept.length < 2) {
      if (opts.quiet) return { factors: [], dropped: 0, mapCount: maps.length, at: new Date().toISOString() };
      throw new HttpError(400, 'TOO_FEW_MAPS', '至少需要两张做决定、做计划或学习的地图，才能找它们之间的共同点');
    }
    const result = await findCommonFactors(ai, { maps, feature: opts.feature ?? 'maps', model, signal: opts.signal });
    await db.query('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()', [KEY, JSON.stringify(result)]);
    return result;
  } finally { running = false; }
}
