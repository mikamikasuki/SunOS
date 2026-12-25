import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiService } from './ai/index.js';
import type { Db } from './db.js';
import type { WorkflowEngine } from './workflows/engine.js';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** Whole-day and row-count query windows: preserve each endpoint's existing range. */
export function integerQuery(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string' && typeof value !== 'number') throw new HttpError(400, 'INVALID_QUERY', '查询参数须为单个整数');
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) throw new HttpError(400, 'INVALID_QUERY', '天数或条数须为整数');
  return Math.min(Math.max(parsed, min), max);
}

export const notFound = (what = '资源') => new HttpError(404, 'NOT_FOUND', `${what}不存在`);

export interface Ctx { db: Db; ai: AiService; engine: WorkflowEngine }

export type Route = (app: FastifyInstance, ctx: Ctx) => void;

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  return schema.parse(value);
}

export const uuid = z.string().uuid();
export const idParam = z.object({ id: uuid });
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  // Years outside 1900-2999 are typos, and date arithmetic near year 0 or 10000 produced ISO strings Postgres rejects
  // (500s found by the 2026-11-14 probe on /api/training?day=0001-01-03 and 9999-12-31).
  const year = Number(value.slice(0, 4));
  if (year < 1900 || year > 2999) return false;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}
export const dateString = z.string().refine(isCalendarDate, '请填写有效的日历日期（YYYY-MM-DD，年份在 1900 到 2999 之间）');

export const modelRef = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']).nullable().optional(),
});

export function today(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** Match the server's local calendar day even when PostgreSQL uses a different timezone or DST changes. */
export function localDayBounds(date: string): [string, string] {
  return [new Date(`${date}T00:00:00`).toISOString(), new Date(`${addDays(date, 1)}T00:00:00`).toISOString()];
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
