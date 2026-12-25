import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Fuzz probe: every GET and DELETE route (except SSE and model/network-bound ones) gets hostile path params and
// query params. The assertion is that no request ever returns >= 500. Failures are kept as findings, not weakened.
// Model calls and outbound fetch are stubbed to throw/reject, so a 500 whose body names the stub is a probe artifact.

type Method = 'GET' | 'DELETE';
interface RouteSpec { method: Method; pattern: string; query: string[] }

// Collected from `app.get('` / `app.delete('` in apps/server/src/routes/*.ts and apps/server/src/domains/invest/routes.ts.
// Query names are the ones each handler reads (req.query, parse(z.object(...), req.query), integerQuery).
// Skipped: GET /api/providers/:id/models (lists models from a live provider over the network).
const ROUTES: RouteSpec[] = [
  { method: 'GET', pattern: '/api/health', query: [] },
  { method: 'GET', pattern: '/api/invest/settings', query: [] },
  { method: 'GET', pattern: '/api/invest/classify', query: ['q'] },
  { method: 'GET', pattern: '/api/invest/share-ratios', query: [] },
  { method: 'GET', pattern: '/api/invest/portfolios', query: [] },
  { method: 'GET', pattern: '/api/invest/portfolios/:id', query: [] },
  { method: 'DELETE', pattern: '/api/invest/portfolios/:id', query: [] },
  { method: 'DELETE', pattern: '/api/invest/holdings/:id', query: [] },
  { method: 'GET', pattern: '/api/invest/user-data', query: [] },
  { method: 'GET', pattern: '/api/invest/user-data/:id/history', query: [] },
  { method: 'GET', pattern: '/api/invest/user-data/:id/history/:revisionId', query: [] },
  { method: 'DELETE', pattern: '/api/invest/user-data/:id', query: [] },
  { method: 'GET', pattern: '/api/invest/theses', query: ['mapId', 'symbol'] },
  { method: 'DELETE', pattern: '/api/invest/theses/:id', query: [] },
  { method: 'GET', pattern: '/api/invest/theses/schedule', query: [] },
  { method: 'GET', pattern: '/api/beliefs', query: ['status', 'due', 'mapId'] },
  { method: 'GET', pattern: '/api/beliefs/:id', query: [] },
  { method: 'DELETE', pattern: '/api/beliefs/:id', query: [] },
  { method: 'GET', pattern: '/api/tasks/value', query: ['days'] },
  { method: 'GET', pattern: '/api/growth', query: [] },
  { method: 'GET', pattern: '/api/training', query: ['day'] },
  { method: 'GET', pattern: '/api/providers', query: [] },
  { method: 'DELETE', pattern: '/api/providers/:id', query: [] },
  { method: 'GET', pattern: '/api/settings/models', query: [] },
  { method: 'GET', pattern: '/api/settings/thinking', query: [] },
  { method: 'GET', pattern: '/api/settings/memory', query: [] },
  { method: 'DELETE', pattern: '/api/settings/memory/:id', query: [] },
  { method: 'GET', pattern: '/api/settings/profile', query: [] },
  { method: 'GET', pattern: '/api/settings/profile/inspection', query: [] },
  { method: 'GET', pattern: '/api/usage', query: [] },
  { method: 'GET', pattern: '/api/workflows/catalog', query: [] },
  { method: 'GET', pattern: '/api/workflows', query: [] },
  { method: 'GET', pattern: '/api/workflows/:id', query: [] },
  { method: 'DELETE', pattern: '/api/workflows/:id', query: [] },
  { method: 'GET', pattern: '/api/workflows/:id/runs', query: ['cursor'] },
  { method: 'GET', pattern: '/api/runs', query: ['cursor'] },
  { method: 'GET', pattern: '/api/runs/:id', query: [] },
  { method: 'GET', pattern: '/api/chat/commands', query: [] },
  { method: 'GET', pattern: '/api/chat/conversations', query: ['mapId', 'workflowId', 'cursor', 'q'] },
  { method: 'GET', pattern: '/api/chat/conversations/:id', query: [] },
  { method: 'GET', pattern: '/api/chat/conversations/:id/export', query: [] },
  { method: 'DELETE', pattern: '/api/chat/conversations/:id', query: [] },
  { method: 'GET', pattern: '/api/chat/messages/:id', query: [] },
  { method: 'DELETE', pattern: '/api/chat/conversations/:id/last-turn', query: [] },
  { method: 'GET', pattern: '/api/lifestyle', query: [] },
  { method: 'GET', pattern: '/api/lifestyle/money', query: ['days'] },
  { method: 'GET', pattern: '/api/dashboard', query: [] },
  { method: 'GET', pattern: '/api/search', query: ['q'] },
  { method: 'GET', pattern: '/api/inbox', query: ['filter', 'cursor', 'summary'] },
  { method: 'GET', pattern: '/api/inbox/:id', query: [] },
  { method: 'DELETE', pattern: '/api/inbox/:id', query: [] },
  { method: 'GET', pattern: '/api/brief/sources', query: [] },
  { method: 'GET', pattern: '/api/brief/latest', query: [] },
  { method: 'GET', pattern: '/api/brief/history', query: ['limit'] },
  { method: 'GET', pattern: '/api/brief/:id', query: [] },
  { method: 'GET', pattern: '/api/journal/lessons', query: [] },
  { method: 'GET', pattern: '/api/journal', query: ['from', 'to', 'kind'] },
  { method: 'GET', pattern: '/api/journal/:id', query: [] },
  { method: 'DELETE', pattern: '/api/journal/:id', query: [] },
  { method: 'GET', pattern: '/api/scouts/templates', query: [] },
  { method: 'GET', pattern: '/api/maps/:id/scouts', query: [] },
  { method: 'GET', pattern: '/api/health/profile', query: [] },
  { method: 'GET', pattern: '/api/health/profile/inspection', query: [] },
  { method: 'DELETE', pattern: '/api/health/goals/:id', query: [] },
  { method: 'GET', pattern: '/api/health/dashboard', query: ['days'] },
  { method: 'GET', pattern: '/api/health/imports', query: [] },
  { method: 'DELETE', pattern: '/api/health/metrics', query: ['metric', 'day', 'source'] },
  { method: 'DELETE', pattern: '/api/health/sources/:source', query: [] },
  { method: 'GET', pattern: '/api/assets/:id', query: [] },
  { method: 'GET', pattern: '/api/health/reports', query: [] },
  { method: 'GET', pattern: '/api/backup', query: ['mode'] },
  { method: 'GET', pattern: '/api/backup/summary', query: [] },
  { method: 'GET', pattern: '/api/tasks', query: ['view'] },
  { method: 'GET', pattern: '/api/tasks/:id', query: [] },
  { method: 'DELETE', pattern: '/api/tasks/:id', query: [] },
  { method: 'GET', pattern: '/api/maps', query: ['archived'] },
  { method: 'GET', pattern: '/api/maps/:id', query: [] },
  { method: 'GET', pattern: '/api/maps/:id/export', query: [] },
  { method: 'DELETE', pattern: '/api/maps/:id', query: [] },
  { method: 'DELETE', pattern: '/api/maps/:id/nodes/:nodeId', query: [] },
  { method: 'DELETE', pattern: '/api/maps/:id/links/:linkId', query: [] },
  { method: 'GET', pattern: '/api/maps/packs', query: [] },
];

const QUERY_VALUES: (string | string[])[] = ['', 'abc', '-1', '0', '99999999999', '2026-02-30', '0001-01-01', '1.5', ['1', '2'], "' OR 1=1 --\"'"];
const STUB_MARKERS = ['probe: model call blocked', 'probe: network blocked'];

let t: TestApp;
let seeded: { mapId: string; nodeId: string; taskId: string; entryId: string; beliefId: string };
const modelSpy = vi.fn(() => { throw new Error('probe: model call blocked'); });

interface Finding { route: string; method: Method; url: string; status: number; kind: 'defect' | 'stub-path'; error: string }
const findings: Finding[] = [];
let requests = 0;
const routesTried = new Set<string>();

async function seed(): Promise<typeof seeded> {
  const map = await t.call('POST', '/api/maps', { kind: 'knowledge', title: 'probe map' });
  const task = await t.call('POST', '/api/tasks', { title: 'probe task', notes: '', priority: 0 });
  const entry = await t.call('POST', '/api/journal', { kind: 'note', title: 'probe entry', body: 'probe body' });
  const belief = await t.call('POST', '/api/beliefs', { statement: 'probe belief' });
  for (const r of [map, task, entry, belief]) if (r.status >= 300) throw new Error(`seed failed: ${r.status} ${r.raw.slice(0, 300)}`);
  const mapId: string = map.body.map.id;
  const node = await t.db.query<{ id: string }>('SELECT id FROM map_nodes WHERE map_id=$1 LIMIT 1', [mapId]);
  const ids = { mapId, nodeId: node.rows[0]?.id, taskId: task.body.id, entryId: entry.body.id, beliefId: belief.body.id };
  for (const [k, v] of Object.entries(ids)) if (!v) throw new Error(`seed produced no ${k}`);
  return ids as typeof seeded;
}

/** Path-param values: a real id where the route's resource exists, then the required hostile variants. */
function pathVariants(pattern: string): Record<string, string>[] {
  const params = [...pattern.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]);
  const real = (p: string): string => {
    if (pattern.startsWith('/api/maps')) {
      if (p === 'id') return seeded.mapId;
      if (p === 'nodeId') return seeded.nodeId;
    }
    if (pattern.startsWith('/api/tasks') && p === 'id') return seeded.taskId;
    if (pattern.startsWith('/api/journal') && p === 'id') return seeded.entryId;
    if (pattern.startsWith('/api/beliefs') && p === 'id') return seeded.beliefId;
    return randomUUID();
  };
  const variants: Array<(p: string) => string> = [real, () => randomUUID(), () => 'not-a-uuid', () => '0', () => 'x'.repeat(300)];
  return variants.map((v) => Object.fromEntries(params.map((p) => [p, v(p)])));
}

function fill(pattern: string, values: Record<string, string>): string {
  return pattern.replace(/:([A-Za-z]+)/g, (_, p: string) => encodeURIComponent(values[p]));
}

function queryString(name: string, value: string | string[]): string {
  if (Array.isArray(value)) return value.map((v) => `${encodeURIComponent(name)}=${encodeURIComponent(v)}`).join('&');
  return `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
}

async function probe(route: RouteSpec, url: string): Promise<void> {
  requests++;
  routesTried.add(`${route.method} ${route.pattern}`);
  const res = await t.call(route.method, url);
  if (res.status < 500) return;
  const kind = STUB_MARKERS.some((m) => res.raw.includes(m)) ? 'stub-path' : 'defect';
  findings.push({ route: `${route.method} ${route.pattern}`, method: route.method, url, status: res.status, kind, error: res.raw.slice(0, 400) });
}

beforeAll(async () => {
  t = await setupTestApp({ prefix: 'sunos_probe_fuzz' });
  seeded = await seed();
  // No model call: AiService.generate throws if anything reaches it.
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(modelSpy as any);
  // No network: any outbound fetch rejects.
  vi.stubGlobal('fetch', () => Promise.reject(new Error('probe: network blocked')));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (t) await t.close();
});

describe('query and path fuzz over every GET/DELETE route', () => {
  it('every listed route is registered', () => {
    const missing = ROUTES.filter((r) => !t.app.hasRoute({ method: r.method, url: r.pattern }));
    expect(missing.map((r) => `${r.method} ${r.pattern}`)).toEqual([]);
  });

  it('no request returns a 5xx', async () => {
    // GETs first so real seeded ids stay alive for the reads; DELETEs afterwards.
    const ordered = [...ROUTES.filter((r) => r.method === 'GET'), ...ROUTES.filter((r) => r.method === 'DELETE')];
    for (const route of ordered) {
      for (const values of pathVariants(route.pattern)) {
        const base = fill(route.pattern, values);
        await probe(route, base);
        for (const name of route.query) {
          for (const value of QUERY_VALUES) {
            await probe(route, `${base}?${queryString(name, value)}`);
          }
        }
      }
    }

    const summary = {
      routes: routesTried.size,
      requests,
      serverErrors: findings.length,
      defects: findings.filter((f) => f.kind === 'defect').length,
      stubPath: findings.filter((f) => f.kind === 'stub-path').length,
    };
    console.log('[probe-query-fuzz] summary', JSON.stringify(summary));
    // Deduplicate by route + error text so each distinct failure appears once, with one example URL.
    const seen = new Map<string, Finding & { urls: string[] }>();
    for (const f of findings) {
      const key = `${f.kind} ${f.route} ${f.status} ${f.error}`;
      const prev = seen.get(key);
      if (prev) prev.urls.push(f.url);
      else seen.set(key, { ...f, urls: [f.url] });
    }
    console.log('[probe-query-fuzz] 5xx (deduplicated)\n' + JSON.stringify([...seen.values()], null, 2));

    expect([...seen.values()].map((f) => `${f.kind} ${f.status} ${f.method} ${f.urls.join(' | ')} :: ${f.error}`)).toEqual([]);
    expect(modelSpy).not.toHaveBeenCalled();
  }, 600_000);
});
