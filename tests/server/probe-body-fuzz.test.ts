import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// Fuzz probe: every POST / PUT / PATCH route (except the SSE chat message stream and the raw upload routes) gets
// hostile JSON bodies, one field at a time, with real and random path params. The assertion is that no request
// ever returns >= 500. Failures are kept as findings, not weakened. The AI stub returns an empty value shaped by the
// request's JSON schema, so model-backed paths still run; a 500 that happens only after the stub ran is reported
// separately as a stub-path artifact (it may come from the stub's empty content rather than from a real defect).

type Method = 'POST' | 'PUT' | 'PATCH';
type Payload = Record<string, unknown> | unknown[];
interface RouteSpec {
  method: Method;
  pattern: string;
  /** Valid base body. Omitted for routes with no body fields (only whole-body variants run). */
  body?: Payload;
  /** Real path params: a seeded token (map, node, task, entry, belief, portfolio, workflow, conversation) or a literal. */
  real?: Record<string, string>;
}

const Z = '0'.repeat(64);
const DATE = '2026-11-14';

interface Seeded { mapId: string; nodeId: string; taskId: string; entryId: string; beliefId: string; portfolioId: string; workflowId: string; conversationId: string }

// Every write route, from `app.post(` / `app.put(` / `app.patch(` in apps/server/src/routes/*.ts and
// apps/server/src/domains/invest/routes.ts. Field names and valid samples come from each handler's zod schema.
// Skipped: POST /api/chat/conversations/:id/messages (SSE when Accept is text/event-stream),
// POST /api/backup/restore and POST /api/health/import/apple (raw uploads).
// Nested objects are fuzzed only at their top level; the inner shapes stay at their valid sample.
function buildRoutes(s: Seeded): RouteSpec[] {
  const M = { id: 'map' };
  const N = { id: 'map', nodeId: 'node' };
  const T = { id: 'task' };
  const P = { id: 'portfolio' };
  const C = { id: 'conversation' };
  const W = { id: 'workflow' };
  const cell = { kind: 'concept', title: 'probe node', position: 0 };
  const taskBase = { title: 'probe task', notes: '', priority: 0, dueDate: null, mapId: null, kind: 'todo', repeat: null, meta: {} };
  const holding = { account: '', symbol: 'AAPL', name: 'Apple', assetClass: 'stock', currency: 'USD', quantity: 10, costBasis: 100, price: 200, optionType: null, strike: null, expiry: null, multiplier: null, meta: {} };
  const profile = { sex: 'male', birthYear: 1990, heightCm: 175, weightKg: 70, activityLevel: 'light', goal: 'maintain', targetWeightKg: 70, conditions: '', diet: '', overrides: {}, goals: [] };
  const wf = { name: 'probe wf', description: '', icon: 'workflow', graph: { nodes: [], edges: [] }, trigger: { type: 'manual' }, inputs: [], enabled: false };
  const providerBase = { id: 'probe-p', kind: 'ollama', name: 'probe', location: 'local', baseUrl: 'http://127.0.0.1:1', apiKey: null, models: [{ id: 'm' }], enabled: true };
  const profileText = { name: 'probe', about: 'probe about' };
  return [
    { method: 'POST', pattern: '/api/beliefs', body: { statement: 'probe', basis: 'b', confidence: '中', conditions: 'c', recheckOn: null, source: 'manual', sourceRef: {}, mapId: s.mapId, probability: 0.5 } },
    { method: 'PATCH', pattern: '/api/beliefs/:id', body: { statement: 'probe', basis: 'b', confidence: '中', conditions: 'c', recheckOn: null }, real: { id: 'belief' } },
    { method: 'POST', pattern: '/api/beliefs/:id/review', body: { verdict: 'holds', outcome: 'o', revisedTo: 'r' }, real: { id: 'belief' } },
    { method: 'PATCH', pattern: '/api/inbox/:id', body: { read: true } },
    { method: 'POST', pattern: '/api/inbox/read-all' },
    { method: 'POST', pattern: '/api/journal', body: { date: DATE, kind: 'note', title: 't', body: 'b', data: {} } },
    { method: 'PATCH', pattern: '/api/journal/:id', body: { date: DATE, kind: 'note', title: 't', body: 'b', data: {}, opId: randomUUID(), _base: {} }, real: { id: 'entry' } },
    { method: 'POST', pattern: '/api/journal/estimate-meal', body: { description: 'two eggs', model: null } },
    { method: 'POST', pattern: '/api/journal/reflect', body: { date: DATE, model: null } },
    { method: 'POST', pattern: '/api/tasks', body: { ...taskBase, opId: randomUUID() } },
    { method: 'POST', pattern: '/api/tasks/batch', body: { items: [taskBase], requestId: randomUUID() } },
    { method: 'PATCH', pattern: '/api/tasks/:id', body: { ...taskBase, status: 'todo', snoozeDays: 1, opId: randomUUID(), _base: {} }, real: T },
    { method: 'POST', pattern: '/api/tasks/:id/huangmao', body: { model: null }, real: T },
    { method: 'POST', pattern: '/api/maps', body: { kind: 'knowledge', title: 'probe map', description: '', icon: '', color: 'blue' } },
    { method: 'POST', pattern: '/api/maps/generate', body: { kind: 'knowledge', prompt: 'learn rust', details: {}, wheel: {}, intent: 'learn', web: false, depth: 'standard', domain: 'health', reality: false } },
    { method: 'POST', pattern: '/api/maps/:id/personalize', body: { model: null }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/resume', body: { answers: { q: 'a' }, model: null }, real: M },
    { method: 'POST', pattern: '/api/maps/import', body: { kind: 'mind', markdown: '# probe' } },
    { method: 'PATCH', pattern: '/api/maps/:id', body: { title: 'probe map', description: 'd', icon: 'i', color: 'blue', meta: {}, archived: false }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/nodes', body: { parentId: s.nodeId, ...cell }, real: M },
    { method: 'PATCH', pattern: '/api/maps/:id/nodes/:nodeId', body: { title: 'probe node', summary: 's', notes: 'n', kind: 'concept', status: 'todo', priority: 0, dueDate: null, data: {}, collapsed: false, parentId: s.nodeId, position: 0 }, real: N },
    { method: 'POST', pattern: '/api/maps/:id/links', body: { sourceId: s.nodeId, targetId: s.nodeId, kind: 'related', label: '' }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/nodes/:nodeId/expand', body: { instruction: '', model: null }, real: N },
    { method: 'POST', pattern: '/api/maps/:id/reality', body: { model: null }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/first-principles', body: { model: null }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/life/resume', real: M },
    { method: 'POST', pattern: '/api/maps/:id/deepen', body: { nodeId: s.nodeId, calls: 1, model: null }, real: M },
    { method: 'PUT', pattern: '/api/maps/packs/:id/sections', body: { disabled: [] }, real: { id: 'health' } },
    { method: 'POST', pattern: '/api/maps/:id/nodes/:nodeId/explain', body: { question: '', model: null }, real: N },
    { method: 'POST', pattern: '/api/maps/:id/nodes/:nodeId/lesson', body: { model: null, reset: false }, real: N },
    { method: 'POST', pattern: '/api/maps/:id/nodes/:nodeId/quiz', body: { model: null }, real: N },
    { method: 'POST', pattern: '/api/maps/:id/nodes/:nodeId/review', body: { grade: 3 }, real: N },
    { method: 'POST', pattern: '/api/maps/:id/nodes/:nodeId/task', real: N },
    { method: 'POST', pattern: '/api/maps/:id/coach', body: { model: null }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/actions', body: { items: [{ title: 'probe action', reason: '', nodeId: s.nodeId, dueInDays: 1 }] }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/paths', body: { context: '', model: null }, real: M },
    { method: 'POST', pattern: '/api/maps/:id/paths/:index/apply', body: { model: null }, real: { id: 'map', index: '0' } },
    { method: 'POST', pattern: '/api/maps/:id/scouts', body: { templateId: 'probe-template', focusNodeId: s.nodeId, mission: 'm', name: 'n', schedule: null }, real: M },
    { method: 'PATCH', pattern: '/api/scouts/:id', body: { mission: 'm', focusNodeId: s.nodeId, name: 'n' } },
    { method: 'POST', pattern: '/api/providers', body: providerBase },
    { method: 'PATCH', pattern: '/api/providers/:id', body: providerBase },
    { method: 'POST', pattern: '/api/providers/:id/test', body: { model: 'm', effort: 'low' } },
    { method: 'PUT', pattern: '/api/settings/models', body: { default: null, features: {}, expected: { default: null, features: {} } } },
    { method: 'PATCH', pattern: '/api/settings/models', body: { default: null, features: {}, expected: { default: null, features: {} } } },
    { method: 'PUT', pattern: '/api/settings/thinking', body: { mode: 'neutral' } },
    { method: 'PATCH', pattern: '/api/settings/profile/repair-field', body: { version: Z, field: 'name', value: 'probe' } },
    { method: 'PATCH', pattern: '/api/settings/profile/repair-shape', body: { version: Z, value: profileText } },
    { method: 'PUT', pattern: '/api/settings/profile', body: profileText },
    { method: 'PATCH', pattern: '/api/settings/profile', body: { expected: profileText, value: profileText } },
    { method: 'PATCH', pattern: '/api/health/profile/repair-field', body: { version: Z, field: 'weightKg', value: 70 } },
    { method: 'PATCH', pattern: '/api/health/profile/repair-shape', body: { version: Z } },
    { method: 'PUT', pattern: '/api/health/profile', body: profile },
    { method: 'PATCH', pattern: '/api/health/profile', body: { changes: { sex: 'male', heightCm: 175 }, clear: [], expected: [] } },
    { method: 'POST', pattern: '/api/health/metrics', body: { items: [{ metric: 'weight_kg', value: 70, date: DATE, add: false }] } },
    { method: 'POST', pattern: '/api/health/ingest' },
    { method: 'POST', pattern: '/api/health/import/csv', body: { text: 'metric,day,value\nweight_kg,2026-11-14,70' } },
    { method: 'POST', pattern: '/api/health/meals/photo', body: { image: `data:image/png;base64,${'A'.repeat(120)}`, note: '', model: null } },
    { method: 'POST', pattern: '/api/health/workouts/estimate', body: { activity: 'run', minutes: 30, intensity: 3 } },
    { method: 'POST', pattern: '/api/health/report', body: { range: 'week', model: null } },
    { method: 'PUT', pattern: '/api/lifestyle/kits/:id', body: { enabled: true, config: {} } },
    { method: 'POST', pattern: '/api/lifestyle/water', body: { ml: 250 } },
    { method: 'PUT', pattern: '/api/lifestyle/prices', body: [{ id: 'rice', label: 'rice', unit: 'kg', price: 10, note: '' }] },
    { method: 'POST', pattern: '/api/lifestyle/deadlines/extract', body: { text: 'probe text, submit the form by 2026-12-01', model: null } },
    { method: 'PUT', pattern: '/api/training/:day/:item', body: { done: true, note: '' }, real: { day: DATE, item: 'info' } },
    { method: 'POST', pattern: '/api/workflows', body: wf },
    { method: 'POST', pattern: '/api/workflows/compose', body: { description: 'a daily reminder', model: null, ask: false, answers: [] } },
    { method: 'PUT', pattern: '/api/workflows/:id', body: { ...wf, expectedRevision: Z }, real: W },
    { method: 'PATCH', pattern: '/api/workflows/:id/enabled', body: { enabled: false }, real: W },
    { method: 'POST', pattern: '/api/workflows/:id/duplicate', real: W },
    { method: 'POST', pattern: '/api/workflows/:id/run', body: { input: {} }, real: W },
    { method: 'POST', pattern: '/api/workflows/:id/test-node', body: { graph: { nodes: [], edges: [] }, nodeId: 'start', input: {} }, real: W },
    { method: 'POST', pattern: '/api/runs/:id/effects/:key/resolve', body: { resolution: 'completed', output: {} }, real: { key: Z } },
    { method: 'POST', pattern: '/api/runs/:id/resume' },
    { method: 'POST', pattern: '/api/runs/:id/answer', body: { nodeId: 'n', values: {}, approved: true, comment: '' } },
    { method: 'POST', pattern: '/api/runs/:id/cancel' },
    { method: 'POST', pattern: '/api/chat/conversations', body: { context: {}, title: 'probe' } },
    { method: 'PATCH', pattern: '/api/chat/conversations/:id', body: { title: 'probe' }, real: C },
    { method: 'POST', pattern: '/api/chat/conversations/:id/cancel', real: C },
    { method: 'PATCH', pattern: '/api/chat/messages/:id/proposals/:index', body: { args: {} }, real: { index: '0' } },
    { method: 'POST', pattern: '/api/chat/messages/:id/proposals/:index/undo', real: { index: '0' } },
    { method: 'POST', pattern: '/api/chat/messages/:id/proposals/:index/preview', real: { index: '0' } },
    { method: 'POST', pattern: '/api/chat/messages/:id/memory', body: { facts: ['probe fact'], replace: [] } },
    { method: 'POST', pattern: '/api/chat/messages/:id/feedback', body: { rating: 'up', reason: '' } },
    { method: 'POST', pattern: '/api/chat/messages/:id/proposals/:index/discard', real: { index: '0' } },
    { method: 'POST', pattern: '/api/chat/messages/:id/proposals/:index/apply', real: { index: '0' } },
    { method: 'POST', pattern: '/api/brief/generate', body: { web: true, model: null } },
    { method: 'PUT', pattern: '/api/brief/:id/items/:index/useful', body: { useful: true, note: '' }, real: { index: '0' } },
    { method: 'POST', pattern: '/api/brief/:id/retry', body: { model: null } },
    { method: 'PUT', pattern: '/api/invest/settings', body: { keys: {}, secUserAgent: 'probe agent', baseCurrency: 'USD', privacy: { weightsOnly: false, hideTickers: false }, noticeSeen: true } },
    { method: 'PUT', pattern: '/api/invest/share-ratios', body: { symbol: 'AAPL', sharesPerUnit: 1 } },
    { method: 'POST', pattern: '/api/invest/asset', body: { symbol: 'AAPL', sections: ['snapshot'], peers: [], benchmark: 'SPY', years: 5, probs: [0.3, 0.4, 0.3], expiry: '2026-12-19', sharesPerUnit: 1, shareRatios: {} } },
    { method: 'POST', pattern: '/api/invest/screen', body: { symbols: ['AAPL'], filters: 'pe<30', shareRatios: {} } },
    { method: 'POST', pattern: '/api/invest/bond', body: { face: 100, couponRate: 0.05, years: 10, frequency: 2, ytm: 0.04, price: 98 } },
    { method: 'POST', pattern: '/api/invest/strategy', body: { symbol: 'AAPL', strategy: 'covered', legs: [{ kind: 'stock', side: 1, qty: 100, price: 200 }], strikes: [], expiry: '2026-12-19', qty: 1, iv: 0.3, volShift: 0 } },
    { method: 'POST', pattern: '/api/invest/maps' },
    { method: 'POST', pattern: '/api/invest/maps/:id/analysis', body: { question: 'q', peers: [], template: 't', model: null, sunxue: false, sharesPerUnit: 1, shareRatios: {} } },
    { method: 'POST', pattern: '/api/invest/maps/:id/nodes/:nodeId/deepen', body: { question: 'q', model: null, shareRatios: {} } },
    { method: 'POST', pattern: '/api/invest/portfolios', body: { name: 'probe pf', baseCurrency: 'USD', benchmark: 'SPY' } },
    { method: 'PATCH', pattern: '/api/invest/portfolios/:id', body: { name: 'probe pf', baseCurrency: 'USD', benchmark: 'SPY' }, real: P },
    { method: 'POST', pattern: '/api/invest/portfolios/:id/holdings', body: holding, real: P },
    { method: 'PATCH', pattern: '/api/invest/holdings/:id', body: holding },
    { method: 'POST', pattern: '/api/invest/portfolios/:id/import', body: { csv: 'symbol,quantity\nAAPL,1', account: '', currency: 'USD', commit: false, replace: false }, real: P },
    { method: 'POST', pattern: '/api/invest/portfolios/:id/analyze', body: { target: {}, shocks: [], benchmark: 'SPY', benchmarkCurrency: 'USD', years: 5 }, real: P },
    { method: 'POST', pattern: '/api/invest/user-data', body: { kind: 'prices', symbol: 'AAPL', csv: 'date,close\n2026-01-02,100', label: '' } },
    { method: 'POST', pattern: '/api/invest/user-data/:id/history', body: { version: 'v1', raw: '[]' } },
    { method: 'POST', pattern: '/api/invest/theses', body: { mapId: null, symbol: 'AAPL', title: 't', thesis: '', evidence: [], conditions: [] } },
    { method: 'PATCH', pattern: '/api/invest/theses/:id', body: { title: 't', thesis: '', evidence: [], conditions: [], status: 'active' } },
    { method: 'PUT', pattern: '/api/invest/theses/schedule', body: { enabled: false } },
    { method: 'POST', pattern: '/api/invest/theses/:id/check' },
  ];
}

const VARIANTS: Array<[string, (v: unknown) => unknown]> = [
  ['wrong-type', (v) => (typeof v === 'string' ? 123 : Array.isArray(v) ? { probe: 1 } : v && typeof v === 'object' ? [] : 'probe-wrong')],
  ['null', () => null],
  ["''", () => ''],
  ['20000-char', () => 'x'.repeat(20_000)],
  ['-1', () => -1],
  ['1e15', () => 1e15],
  ["'2026-02-30'", () => '2026-02-30'],
  ["'0001-01-01'", () => '0001-01-01'],
];
const WHOLE_BODIES: Array<[string, unknown]> = [['{}', {}], ['[]', []], ['null', null], ['"string"', 'string'], ['123', 123]];
const EXTRA = '__probe_unknown_field__';

interface Body { label: string; payload: unknown }
const EMPTY_LABEL = 'none';

/** One request per (field, hostile value), other fields kept valid. Arrays mutate their first element. */
function bodiesFor(spec: RouteSpec): Body[] {
  const out: Body[] = [{ label: EMPTY_LABEL, payload: undefined }];
  for (const [label, value] of WHOLE_BODIES) out.push({ label: `whole ${label}`, payload: value });
  const base = spec.body;
  if (base === undefined) return out;
  const mutate = (fn: (obj: Record<string, unknown>) => Record<string, unknown>): Payload => {
    if (Array.isArray(base)) {
      const [first = {}, ...rest] = base as Record<string, unknown>[];
      return [fn(first as Record<string, unknown>), ...rest];
    }
    return fn(base as Record<string, unknown>);
  };
  out.push({ label: 'valid', payload: base });
  const fields = Array.isArray(base) ? Object.keys((base[0] ?? {}) as object) : Object.keys(base);
  for (const field of fields) {
    const sample = Array.isArray(base) ? (base[0] as Record<string, unknown>)[field] : (base as Record<string, unknown>)[field];
    for (const [name, make] of VARIANTS) {
      out.push({ label: `${field}=${name}`, payload: mutate((obj) => ({ ...obj, [field]: make(sample) })) });
    }
  }
  out.push({ label: `extra ${EXTRA}`, payload: mutate((obj) => ({ ...obj, [EXTRA]: 'probe' })) });
  return out;
}

let t: TestApp;
let seeded: Seeded;
let stubCalls = 0;
let requests = 0;

interface Finding { route: string; method: Method; url: string; body: string; status: number; kind: 'defect' | 'stub-path'; error: string }
const findings: Finding[] = [];
const routesTried = new Set<string>();

/** A minimal value shaped by the request's JSON schema: empty strings and arrays, zero numbers, false booleans. */
function emptyFor(schema: any): unknown {
  if (!schema || typeof schema !== 'object') return {};
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  for (const key of ['anyOf', 'oneOf'] as const) if (Array.isArray(schema[key]) && schema[key].length) return emptyFor(schema[key][0]);
  switch (schema.type) {
    case 'array': return [];
    case 'string': return '';
    case 'number': case 'integer': return 0;
    case 'boolean': return false;
    case 'null': return null;
    default: {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(schema.properties ?? {})) out[key] = emptyFor(value);
      return out;
    }
  }
}

async function seed(): Promise<Seeded> {
  const map = await t.call('POST', '/api/maps', { kind: 'knowledge', title: 'probe map' });
  const task = await t.call('POST', '/api/tasks', { title: 'probe task', notes: '', priority: 0 });
  const entry = await t.call('POST', '/api/journal', { kind: 'note', title: 'probe entry', body: 'probe body' });
  const belief = await t.call('POST', '/api/beliefs', { statement: 'probe belief' });
  const portfolio = await t.call('POST', '/api/invest/portfolios', { name: 'probe pf' });
  const workflow = await t.call('POST', '/api/workflows', wfSeed());
  const conversation = await t.call('POST', '/api/chat/conversations', { title: 'probe chat' });
  for (const [name, r] of Object.entries({ map, task, entry, belief, portfolio, workflow, conversation })) {
    if (r.status >= 300) throw new Error(`seed ${name} failed: ${r.status} ${r.raw.slice(0, 300)}`);
  }
  const mapId: string = map.body.map.id;
  const node = await t.db.query<{ id: string }>('SELECT id FROM map_nodes WHERE map_id=$1 LIMIT 1', [mapId]);
  const ids = {
    mapId, nodeId: node.rows[0]?.id, taskId: task.body.id, entryId: entry.body.id, beliefId: belief.body.id,
    portfolioId: portfolio.body.id, workflowId: workflow.body.id, conversationId: conversation.body.id ?? conversation.body.conversation?.id,
  };
  for (const [k, v] of Object.entries(ids)) if (!v) throw new Error(`seed produced no ${k}`);
  return ids as Seeded;
}

function wfSeed() {
  return { name: 'probe wf', description: '', icon: 'workflow', graph: { nodes: [], edges: [] }, trigger: { type: 'manual' }, inputs: [], enabled: false };
}

/** Path params: a real seeded id where one exists (or a literal), then a random uuid. */
function pathVariants(spec: RouteSpec): Record<string, string>[] {
  const params = [...spec.pattern.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]);
  const seededIds: Record<string, string> = {
    map: seeded.mapId, node: seeded.nodeId, task: seeded.taskId, entry: seeded.entryId, belief: seeded.beliefId,
    portfolio: seeded.portfolioId, workflow: seeded.workflowId, conversation: seeded.conversationId,
  };
  const real = Object.fromEntries(params.map((p) => [p, spec.real?.[p] ? (seededIds[spec.real[p]] ?? spec.real[p]) : randomUUID()]));
  const random = Object.fromEntries(params.map((p) => [p, p === 'index' ? '9' : randomUUID()]));
  return [real, random];
}

function fill(pattern: string, values: Record<string, string>): string {
  return pattern.replace(/:([A-Za-z]+)/g, (_, p: string) => encodeURIComponent(values[p]));
}

async function probe(spec: RouteSpec, url: string, body: Body): Promise<void> {
  requests++;
  routesTried.add(`${spec.method} ${spec.pattern}`);
  const before = stubCalls;
  const res = await t.call(spec.method, url, body.payload === undefined ? undefined : JSON.stringify(body.payload));
  if (res.status < 500) return;
  // A 502 that names an unusable model reply is the correct answer when the (stubbed) model returned empty content: it
  // tells the user the model failed. Only those exact codes, only on a path that called the model; any 500, or any
  // other 5xx, is still a finding (2026-11-14).
  const code = /"code":"([A-Z_]+)"/.exec(res.raw)?.[1];
  if (res.status === 502 && stubCalls > before && code && ['MODEL_EMPTY', 'COMPOSE_FAILED', 'MODEL_INCOMPLETE'].includes(code)) return;
  const kind = stubCalls > before ? 'stub-path' : 'defect';
  const sent = body.payload === undefined ? '(no body)' : JSON.stringify(body.payload).slice(0, 160);
  findings.push({ route: spec.pattern, method: spec.method, url, body: `${body.label} ${sent}`, status: res.status, kind, error: res.raw.slice(0, 400) });
}

// Model-backed routes call ai.generate. The stub returns an empty value shaped by the request's JSON schema,
// so the handler's happy path still runs instead of failing before reaching its own validation.
const aiStub = vi.fn(async (request: { schema?: Record<string, unknown> }) => {
  stubCalls++;
  const json = emptyFor(request.schema);
  return { text: JSON.stringify(json), json, usage: { inputTokens: 0, outputTokens: 0, costUsd: null }, model: { providerId: 'probe', model: 'probe', effort: null }, durationMs: 0 };
});

beforeAll(async () => {
  t = await setupTestApp({ prefix: 'sunos_probe_body' });
  seeded = await seed();
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(aiStub as any);
  // No network: any outbound fetch rejects.
  vi.stubGlobal('fetch', () => Promise.reject(new Error('probe: network blocked')));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (t) await t.close();
});

describe('body fuzz over every POST/PUT/PATCH route', () => {
  it('every listed route is registered', () => {
    const routes = buildRoutes(seeded);
    const missing = routes.filter((r) => !t.app.hasRoute({ method: r.method, url: r.pattern }));
    expect(missing.map((r) => `${r.method} ${r.pattern}`)).toEqual([]);
  });

  it('no request returns a 5xx', async () => {
    for (const spec of buildRoutes(seeded)) {
      const seen = new Set<string>();
      for (const values of pathVariants(spec)) {
        const url = fill(spec.pattern, values);
        if (seen.has(url)) continue;
        seen.add(url);
        for (const body of bodiesFor(spec)) await probe(spec, url, body);
      }
    }

    const stubPath = findings.filter((f) => f.kind === 'stub-path');
    const defects = findings.filter((f) => f.kind === 'defect');
    console.log('[probe-body-fuzz] summary', JSON.stringify({ routes: routesTried.size, requests, serverErrors: findings.length, defects: defects.length, stubPath: stubPath.length, stubCalls }));

    // Deduplicate by kind + route + error text so each distinct failure appears once, with example bodies.
    const dedup = new Map<string, Finding & { examples: string[]; count: number }>();
    for (const f of findings) {
      const key = `${f.kind} ${f.method} ${f.route} ${f.status} ${f.error}`;
      const prev = dedup.get(key);
      if (prev) { prev.count++; if (prev.examples.length < 5) prev.examples.push(`${f.url} <- ${f.body}`); }
      else dedup.set(key, { ...f, examples: [`${f.url} <- ${f.body}`], count: 1 });
    }
    console.log('[probe-body-fuzz] 5xx (deduplicated)\n' + JSON.stringify([...dedup.values()], null, 2));

    expect([...dedup.values()].map((f) => `${f.kind} ${f.status} ${f.method} ${f.route} x${f.count} :: ${f.examples[0]} :: ${f.error}`)).toEqual([]);
  }, 1_800_000);
});
