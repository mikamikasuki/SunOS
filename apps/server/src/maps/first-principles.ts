/**
 * The 「第一性原理」 section of a map: runs the shared first-principles agent in the background with what the map
 * already knows (its request, options, the user's situation and the field research), and keeps the result in
 * maps.meta.firstPrinciples. One run at a time per map; a run left 'running' by a restart can be started again.
 */
import { z } from 'zod';
import type { AiService } from '../ai/index.js';
import { one, type Db } from '../db.js';
import { HttpError, modelRef, notFound, parse } from '../http.js';
import { analyzeFirstPrinciples } from '../thinking/first-principles.js';

const STALE_MS = 15 * 60_000;

async function setState(db: Db, id: string, value: Record<string, unknown>) {
  await db.query("UPDATE maps SET meta = jsonb_set(meta, '{firstPrinciples}', $2::jsonb) WHERE id=$1", [id, JSON.stringify(value)]);
}

/** A progress update: applies only while this same run is still running, so it can never undo a finished state. */
async function setStage(db: Db, id: string, startedAt: string, value: Record<string, unknown>) {
  await db.query(`UPDATE maps SET meta = jsonb_set(meta, '{firstPrinciples}', $2::jsonb) WHERE id=$1
    AND meta->'firstPrinciples'->>'status' = 'running' AND meta->'firstPrinciples'->>'startedAt' = $3`, [id, JSON.stringify(value), startedAt]);
}

/** The question and the known facts for one map, by kind. */
export function mapQuestion(map: { title: string; description: string; kind: string; meta: Record<string, any> }, rootNotes = '') {
  const atlas = map.meta.atlas ?? {};
  const life = map.meta.life;
  const reality = map.meta.reality;
  const intent = atlas.intent as string | undefined;
  const prompt = String(map.meta.prompt ?? map.title);
  const topic = map.kind === 'life' ? `怎样达成「${map.title}」：${prompt}`
    : !intent || intent === 'learn' ? `「${map.title}」这个领域的底层原理：哪些基本事实决定了它怎么运作、怎么学最有效、学会以后怎样用它赢`
      : prompt;
  const parts: string[] = [];
  if (map.description) parts.push(`一句话：${map.description}`);
  if (rootNotes) parts.push(`地图概览：${rootNotes.replace(/\s+/g, ' ').slice(0, 1500)}`);
  if (atlas.personal?.answers) parts.push(`用户的情况：${Object.entries(atlas.personal.answers as Record<string, string>).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join('；')}`);
  if (Array.isArray(atlas.options) && atlas.options.length) parts.push(`可选方案：${atlas.options.map((o: any) => `${o.name}（${o.cost ?? ''}）`).join('；')}`);
  if (life) parts.push(`现状：${String(life.situation ?? '').slice(0, 500)}\n本质：${String(life.coreProblem ?? '').slice(0, 600)}\n路线：${(life.paths ?? []).map((p: any) => `${p.name}（成功率${p.odds}）`).join('；')}`);
  if (reality?.adjudication) {
    const adj = reality.adjudication;
    parts.push(`调研结论：${adj.summary ?? ''}${adj.baseRate ? `；同类整体：${adj.baseRate.referenceClass} ${adj.baseRate.rate}（${adj.baseRate.source}）` : ''}${adj.worstCase ? `；较坏情况：${adj.worstCase}` : ''}`);
  }
  if (Array.isArray(reality?.signals) && reality.signals.length) parts.push(`硬数据：${reality.signals.slice(0, 8).map((s: any) => `${s.metric} ${s.value}（${s.source}${s.date ? `，${s.date}` : ''}）`).join('；')}`);
  if (Array.isArray(reality?.beliefs) && reality.beliefs.length) parts.push(`已检验的说法：${reality.beliefs.slice(0, 6).map((b: any) => `${b.belief}→${b.verdict}`).join('；')}`);
  return { topic, context: parts.join('\n') };
}

export async function startMapFirstPrinciples(db: Db, ai: AiService, id: string, body: unknown) {
  const { model } = parse(z.object({ model: modelRef.nullable().optional() }), body ?? {});
  const map = await one<any>(db, 'SELECT id, title, description, kind, meta FROM maps WHERE id=$1', [id]);
  if (!map) throw notFound('地图');
  if (map.kind === 'invest') throw new HttpError(400, 'FP_UNSUPPORTED', '投资分析地图有自己的深度分析，这里不做第一性原理分析');
  const current = map.meta.firstPrinciples;
  if (current?.status === 'running' && Date.now() - Date.parse(current.startedAt ?? 0) < STALE_MS) throw new HttpError(409, 'FP_RUNNING', '第一性原理分析正在进行，请稍候');
  const root = await one<{ notes: string }>(db, 'SELECT notes FROM map_nodes WHERE map_id=$1 AND parent_id IS NULL', [id]);
  const { topic, context } = mapQuestion(map, root?.notes ?? '');
  const startedAt = new Date().toISOString();
  // A previous result stays visible while the new one runs.
  const previous = current?.status === 'done' ? current : current?.previous ?? null;
  await setState(db, id, { status: 'running', stage: '准备', startedAt, previous });
  void (async () => {
    try {
      // Stage writes used to be fire-and-forget: one landing after 「done」 left the map stuck on running (seen as an
      // intermittent test timeout once a fourth stage was added). They now go through one queue that the final write
      // waits for, and each applies only while this run is still running.
      let stages: Promise<void> = Promise.resolve();
      const onStage = (stage: string) => { stages = stages.then(() => setStage(db, id, startedAt, { status: 'running', stage, startedAt, previous })).catch(() => undefined); };
      try {
        const result = await analyzeFirstPrinciples(ai, { topic, context, feature: 'maps.firstPrinciples', model, onStage, web: Boolean(map.meta?.web) });
        await stages;
        await setState(db, id, { status: 'done', ...result });
      } catch (error) {
        await stages;
        throw error;
      }
    } catch (error) {
      await setState(db, id, { status: 'failed', error: (error as Error).message.slice(0, 300), at: new Date().toISOString(), previous });
    }
  })();
  return { status: 'running', startedAt };
}
