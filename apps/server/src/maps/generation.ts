import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Queryable } from '../db.js';
import { executionSignals } from '../execution.js';
import { HttpError } from '../http.js';

interface Failure { patch: Record<string, unknown>; attempt: string | null }
const pending = new WeakMap<Queryable, Map<string, Map<string | null, Failure>>>();
const generationContext = new AsyncLocalStorage<{ db: Queryable; mapId: string; attempt: string | null }>();
const update = "UPDATE maps SET meta=jsonb_set(meta,'{generation}',coalesce(meta->'generation','{}'::jsonb)||$2::jsonb), updated_at=now() WHERE id=$1";
const updateAttempt = `${update} AND (meta->'generation'->>'attempt') IS NOT DISTINCT FROM $3::text`;
const updateFailure = `${updateAttempt} AND coalesce(meta->'generation'->>'status','') <> 'done'`;

/** A failed terminal write must not turn the background task into an unhandled rejection. */
export async function setGeneration(db: Queryable, mapId: string, patch: Record<string, unknown>) {
  const context = generationContext.getStore();
  const guarded = patch.status !== 'running' && context?.db === db && context.mapId === mapId;
  const attempt = patch.status === 'running' ? randomUUID() : null;
  const value = attempt ? { ...patch, attempt } : patch;
  const expectedAttempt = guarded ? context.attempt : null;
  const previous = pending.get(db)?.get(mapId)?.get(expectedAttempt);
  try {
    const result = await db.query(guarded ? (patch.status === 'failed' ? updateFailure : updateAttempt) : update, [mapId, JSON.stringify(value), ...(guarded ? [context.attempt] : [])]);
    const failures = pending.get(db)?.get(mapId);
    if (result.rowCount && patch.status !== undefined && patch.status !== 'running' && failures?.get(expectedAttempt) === previous) failures?.delete(expectedAttempt);
  } catch (error) {
    if (patch.status !== 'failed') throw error;
    let failures = pending.get(db);
    if (!failures) { failures = new Map(); pending.set(db, failures); }
    let attempts = failures.get(mapId);
    if (!attempts) { attempts = new Map(); failures.set(mapId, attempts); }
    attempts.set(expectedAttempt, { patch: { ...patch, finishedAt: new Date().toISOString() }, attempt: expectedAttempt });
    console.error('探图终态保存待重试', { mapId, code: (error as { code?: string } | null)?.code });
  }
  return attempt;
}

export async function flushGenerationFailures(db: Queryable, onlyMapId?: string, throwOnFailure = false) {
  for (const [mapId, attempts] of pending.get(db) ?? []) {
    if (onlyMapId !== undefined && mapId !== onlyMapId) continue;
    for (const [attempt, failure] of attempts) {
      try {
        // A new start changes its attempt in the same UPDATE as its running status.
        // PostgreSQL rechecks this predicate after concurrent row updates finish.
        await db.query(updateFailure, [mapId, JSON.stringify(failure.patch), attempt]);
        if (attempts.get(attempt) === failure) attempts.delete(attempt);
      } catch (error) {
        // Keep the failure available until storage recovers. A retry must not
        // replace its attempt identity before this fact can be flushed.
        if (throwOnFailure) throw error;
      }
    }
    if (!attempts.size && pending.get(db)?.get(mapId) === attempts) pending.get(db)?.delete(mapId);
  }
}

export function generationFailure(db: Queryable, mapId: string, generation?: Record<string, unknown>) {
  if (generation?.status === 'done') return undefined;
  const attempt = typeof generation?.attempt === 'string' ? generation.attempt : null;
  return pending.get(db)?.get(mapId)?.get(attempt)?.patch;
}

interface Job { controller: AbortController; completion: Promise<void>; key?: string }
const jobs = new WeakMap<Queryable, Map<string, Set<Job>>>();
const deleting = new WeakMap<Queryable, Set<string>>();

const preparing = new WeakMap<Queryable, Map<string, Promise<void>>>();

/** Reserve only this map's start preparation; unrelated maps still start independently. */
export async function withMapGenerationStart<T>(db: Queryable, mapId: string, start: () => Promise<T>): Promise<T> {
  let maps = preparing.get(db);
  if (!maps) { maps = new Map(); preparing.set(db, maps); }
  if (maps.has(mapId) || jobs.get(db)?.get(mapId)?.size || deleting.get(db)?.has(mapId)) {
    throw new HttpError(409, 'GENERATION_RUNNING', '这张地图正在探索或准备探索，请等待当前探索完成');
  }
  let finish!: () => void;
  const preparation = new Promise<void>((resolve) => { finish = resolve; });
  maps.set(mapId, preparation);
  try {
    await flushGenerationFailures(db, mapId, true);
    return await start();
  } finally {
    finish();
    if (maps.get(mapId) === preparation) maps.delete(mapId);
  }
}

export function mapJobRunning(db: Queryable, mapId: string, key: string) {
  return [...(jobs.get(db)?.get(mapId) ?? [])].some((job) => job.key === key);
}

export function mapWorkerRunning(db: Queryable, mapId: string) {
  return Boolean(preparing.get(db)?.has(mapId) || jobs.get(db)?.get(mapId)?.size);
}

export function launchMapJob(db: Queryable, mapId: string, work: () => Promise<unknown>, key?: string, attempt: string | null = null) {
  if (key && mapJobRunning(db, mapId, key)) return;
  let maps = jobs.get(db);
  if (!maps) { maps = new Map(); jobs.set(db, maps); }
  let running = maps.get(mapId);
  if (!running) { running = new Set(); maps.set(mapId, running); }
  const job: Job = { controller: new AbortController(), completion: Promise.resolve(), key };
  if (deleting.get(db)?.has(mapId)) job.controller.abort();
  running.add(job);
  const runningJobs = running;
  const mapJobs = maps;
  job.completion = executionSignals.run(job.controller.signal, () => generationContext.run({ db, mapId, attempt }, async () => {
    try {
      if (job.controller.signal.aborted) throw new HttpError(499, 'CANCELLED', '探索已取消');
      const exists = await db.query('SELECT id FROM maps WHERE id=$1', [mapId]);
      if (!exists.rowCount || job.controller.signal.aborted) throw new HttpError(499, 'CANCELLED', '地图已删除或探索已取消');
      await work();
      if (job.controller.signal.aborted) throw new HttpError(499, 'CANCELLED', '探索已取消');
    } catch (error) {
      await setGeneration(db, mapId, { status: 'failed', error: job.controller.signal.aborted ? '探索已取消' : error instanceof Error ? error.message : String(error) });
    } finally {
      runningJobs.delete(job);
      if (!runningJobs.size) mapJobs.delete(mapId);
    }
  }));
}

/** Resolves when every job running for this map has finished (used by callers that answer only after the work). */
export async function mapJobsSettled(db: Queryable, mapId: string) {
  await Promise.allSettled([...(jobs.get(db)?.get(mapId) ?? [])].map((job) => job.completion));
}

export async function cancelMapJobs(db: Queryable, mapId: string) {
  let removed = deleting.get(db);
  if (!removed) { removed = new Set(); deleting.set(db, removed); }
  removed.add(mapId);
  await preparing.get(db)?.get(mapId);
  const running = [...(jobs.get(db)?.get(mapId) ?? [])];
  for (const job of running) job.controller.abort();
  await Promise.allSettled(running.map((job) => job.completion));
}

export function releaseMapJobs(db: Queryable, mapId: string) { deleting.get(db)?.delete(mapId); }

export async function cancelAllMapJobs(db: Queryable) {
  for (const mapId of jobs.get(db)?.keys() ?? []) await cancelMapJobs(db, mapId);
}
