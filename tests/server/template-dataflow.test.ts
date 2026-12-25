import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { templates as coreTemplates } from '../../apps/server/src/workflows/templates.js';
import { exploreTemplates } from '../../apps/server/src/workflows/explore-templates.js';
import { packTemplates } from '../../apps/server/src/domains/registry.js';
import { lookup, renderText } from '../../apps/server/src/workflows/template.js';
import { rows } from '../../apps/server/src/db.js';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

// Data-path audit of every built-in template (core, explore, invest).
// Each template is instantiated through POST /api/workflows, run on a seeded isolated database with the model
// and the network stubbed, and then every step that ran is re-rendered from the config the run graph stored
// against the scope the engine built (run input plus upstream outputs). The engine stores raw config per step,
// so the rendering here mirrors nodes.ts (renderText on each text field) and is checked with the real renderer.

const all = [...coreTemplates, ...exploreTemplates, ...packTemplates()];
const EXPRESSION = /\{\{\s*([^}]+?)\s*\}\}/g;

// Plausible values for declared inputs, keyed by the input's reference name. Anything not listed uses the
// template default, or a neutral Chinese placeholder.
const SAMPLE: Record<string, string> = {
  topic: '人工智能', goal: '学会 Rust 编程', question: '要不要换到新的工作城市', options: '大厂\n创业公司',
  decision: '是否换工作', symbol: 'AAPL', symbols: 'AAPL,MSFT', portfolio: '测试组合', context: '希望三年内积累存款',
  constraints: '每周最多 5 小时', priorities: '收入稳定、通勤短', audience: '对这个主题不熟悉的家人', level: '零基础',
  peers: 'MSFT', feeds: 'https://example.com/feed.xml',
};

interface Issue { nodeId: string; field: string; template: string; detail: string }
interface Summary { id: string; stepsRun: number; stepsSucceeded: number; stepsFailed: string[]; refs: number; broken: Issue[]; emptyData: Issue[]; promptIssues: string[]; inboxIssues: string[]; note: string }

const audit: Summary[] = [];
let t: TestApp;
let mapId = '';
const stubCalls = { prompts: [] as { prompt: string; system: string; schema: boolean }[] };

// Walks a JSON schema and produces a value that satisfies every required field. Strings are '测试内容' except URL
// and date keys; numbers are 1; arrays hold one item; booleans are true; a nullable type takes its non-null form.
function fill(schema: any, key = ''): any {
  if (!schema || typeof schema !== 'object') return '测试内容';
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  if (Array.isArray(schema.oneOf ?? schema.anyOf)) return fill((schema.oneOf ?? schema.anyOf).find((s: any) => s?.type !== 'null') ?? {}, key);
  let type = schema.type;
  if (Array.isArray(type)) type = type.find((x: string) => x !== 'null') ?? 'string';
  if (!type && schema.properties) type = 'object';
  if (!type && schema.items) type = 'array';
  switch (type) {
    case 'object':
      if (schema.properties) return Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, fill(v, k)]));
      if (schema.additionalProperties && typeof schema.additionalProperties === 'object') return { 测试内容: fill(schema.additionalProperties) };
      return {};
    // Two options, because the compare step needs at least two candidates to rank; every other array is one item.
    case 'array': return Array.from({ length: key === 'options' ? 2 : 1 }, (_, i) => {
      const item = fill(schema.items ?? {}, key);
      // Candidate names must differ or the compare step refuses duplicates.
      if (key === 'options' && item && typeof item === 'object' && 'name' in item) item.name = `测试方案${i + 1}`;
      return item;
    });
    case 'number':
    case 'integer': return 1;
    case 'boolean': return true;
    default:
      if (/url|link|href/i.test(key)) return 'https://example.com/test';
      if (/date/i.test(key)) return '2026-01-01';
      return '测试内容';
  }
}

const modelRef = { providerId: 'stub', model: 'stub', effort: null };
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0 };

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>测试订阅</title>
<item><title>测试文章一</title><link>https://example.com/one</link><pubDate>Mon, 01 Jan 2026 00:00:00 GMT</pubDate><description>测试摘要一</description></item>
<item><title>测试文章二</title><link>https://example.com/two</link><pubDate>Tue, 02 Jan 2026 00:00:00 GMT</pubDate><description>测试摘要二</description></item>
</channel></rss>`;

beforeAll(async () => {
  t = await setupTestApp({ prefix: 'sunos_dataflow' });
  // Seed: tasks due today and overdue, two journal entries, a knowledge map with children, and a belief due tomorrow.
  await t.call('POST', '/api/tasks', { title: '写周报', dueDate: today() });
  await t.call('POST', '/api/tasks', { title: '还欠的账单', dueDate: addDays(today(), -2) });
  await t.call('POST', '/api/journal', { kind: 'note', title: '测试日记一', body: '今天专注完成了一件事。' });
  await t.call('POST', '/api/journal', { kind: 'note', title: '测试日记二', body: '睡得不错，散步二十分钟。' });
  const map = await t.call('POST', '/api/maps', { kind: 'knowledge', title: '测试知识地图', description: '数据流审计用的地图' });
  mapId = map.body.id ?? map.body.map?.id;
  const tree = await t.call('GET', `/api/maps/${mapId}`);
  const nodes: any[] = tree.body.nodes ?? [];
  const root = nodes.find((n) => n.parentId == null) ?? nodes[0];
  if (root) {
    await t.call('POST', `/api/maps/${mapId}/nodes`, { parentId: root.id, title: '测试概念甲', kind: 'concept' });
    await t.call('POST', `/api/maps/${mapId}/nodes`, { parentId: root.id, title: '测试概念乙', kind: 'concept' });
  }
  const belief = await t.call('POST', '/api/beliefs', { statement: '测试判断：明天会下雨', recheckOn: addDays(today(), 1) });
  expect(belief.status).toBe(201);

  // Model stub: schema calls get a filled JSON answer, others get plain text. Every prompt is recorded.
  vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    stubCalls.prompts.push({ prompt: String(req.prompt ?? ''), system: String(req.system ?? ''), schema: Boolean(req.schema) });
    if (req.schema) {
      const json = fill(req.schema);
      return { text: JSON.stringify(json), json, usage, model: modelRef, durationMs: 1 } as any;
    }
    return { text: '测试输出', json: null, usage, model: modelRef, durationMs: 1 } as any;
  });
  // Network stub: the rss and http nodes read fixed local content; no real request leaves the process.
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
    const url = String(input?.url ?? input);
    if (/feed|rss|xml/i.test(url)) return new Response(RSS, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    return new Response('<html><head><title>测试页面</title></head><body><p>测试正文内容</p></body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  });
}, 120_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await t?.close();
  // Summary for the report: one line per template.
  for (const s of audit) {
    console.log(`[dataflow] ${s.id}: ran ${s.stepsRun} (ok ${s.stepsSucceeded}, failed ${s.stepsFailed.length ? s.stepsFailed.join(',') : 'none'}), refs ${s.refs}, broken ${s.broken.length}, empty-by-data ${s.emptyData.length}, prompt issues ${s.promptIssues.length}${s.note ? ` | ${s.note}` : ''}`);
    for (const b of s.broken) console.log(`[dataflow]   BROKEN ${s.id} ${b.nodeId}.${b.field}: ${b.template} :: ${b.detail}`);
    for (const e of s.emptyData) console.log(`[dataflow]   EMPTY ${s.id} ${e.nodeId}.${e.field}: ${e.template} :: ${e.detail}`);
  }
});

function inputFor(tpl: (typeof all)[number]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of tpl.inputs as any[]) {
    if (field.type === 'map') out[field.key] = mapId;
    else if (field.type === 'url') out[field.key] = 'https://example.com/article';
    else if (field.type === 'number') out[field.key] = Number(field.default ?? 1);
    else out[field.key] = SAMPLE[field.key] ?? field.default ?? '测试内容';
  }
  return out;
}

/** Every string inside a node's config, with a path for reporting. */
function configStrings(value: unknown, path = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => configStrings(v, `${path}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => configStrings(v, path ? `${path}.${k}` : k));
  return [];
}

/**
 * Re-renders one run's executed steps. A reference is broken when its path is not produced upstream (lookup returns
 * undefined) or it renders empty without a default. A reference that is present but renders empty because the upstream
 * step found nothing (an empty list, count 0) is reported as empty-by-data: that reflects the seeded data, not the template.
 */
function auditSteps(detail: any, summary: Summary) {
  const graphNodes = new Map<string, any>((detail.graph?.nodes ?? []).map((n: any) => [n.id, n]));
  const scope: Record<string, any> = { input: detail.input ?? {} };
  for (const step of detail.steps) if (step.status === 'succeeded') scope[step.nodeId] = step.output;
  for (const step of detail.steps) {
    if (step.status !== 'succeeded' && step.status !== 'failed') continue;
    summary.stepsRun++;
    if (step.status === 'succeeded') summary.stepsSucceeded++;
    else summary.stepsFailed.push(`${step.nodeId}(${(step.error ?? '').slice(0, 80)})`);
    const node = graphNodes.get(step.nodeId);
    if (!node) continue;
    // A foreach step renders its prompt once per item, with `item` and `index` in scope.
    const listPath = node.type === 'foreach' ? String(node.config?.list ?? '').replace(/^\{\{\s*|\s*\}\}$/g, '') : '';
    const itemList = listPath ? lookup(scope, listPath.split('|')[0].trim()) : undefined;
    const scopes: Record<string, any>[] = Array.isArray(itemList) && itemList.length ? itemList.map((item, index) => ({ ...scope, item, index })) : [scope];
    for (const { path, text } of configStrings(node.config ?? {})) {
      if (!text.includes('{{')) continue;
      for (const sc of scopes) {
        for (const match of text.matchAll(EXPRESSION)) {
          const body = match[1].trim();
          const parts = body.split('|').map((p) => p.trim());
          const hasDefault = parts.slice(1).some((f) => /^default(:|$)/.test(f));
          const sourcePath = parts[0];
          if (sourcePath.startsWith('"')) continue;
          summary.refs++;
          const value = lookup(sc, sourcePath);
          const rendered = renderText(`{{${body}}}`, sc);
          const issue = { nodeId: node.id, field: path, template: match[0], detail: '' };
          if (value === undefined && !hasDefault) {
            summary.broken.push({ ...issue, detail: `路径「${sourcePath}」上游没有产生这个值` });
          } else if (rendered === '' && !hasDefault) {
            summary.emptyData.push({ ...issue, detail: `路径「${sourcePath}」存在但渲染为空（上游数据为空）` });
          }
        }
        const whole = renderText(text, sc);
        if (whole.includes('{{')) summary.broken.push({ nodeId: node.id, field: path, template: text, detail: '渲染后仍含未解析的 {{' });
      }
    }
  }
  return summary;
}

describe.each(all.map((tpl) => [tpl.id, tpl] as const))('template data path: %s', (id, tpl) => {
  it('runs with stubs and every rendered reference resolves', async () => {
    const summary: Summary = { id, stepsRun: 0, stepsSucceeded: 0, stepsFailed: [], refs: 0, broken: [], emptyData: [], promptIssues: [], inboxIssues: [], note: '' };
    audit.push(summary);
    const created = await t.call('POST', '/api/workflows', { templateId: id });
    expect(created.status).toBe(200);
    const wfId = created.body.id as string;
    stubCalls.prompts.length = 0;
    const started = await t.call('POST', `/api/workflows/${wfId}/run`, { input: inputFor(tpl) });
    if (started.status !== 200) {
      summary.note = `run refused: ${started.body?.message ?? started.body?.error ?? started.raw.slice(0, 120)}`;
      expect(started.status).toBe(200);
      return;
    }
    const finished = await waitForRun(t, started.body.runId, 60_000);
    const detail = (await t.call('GET', `/api/runs/${started.body.runId}`)).body;
    auditSteps(detail, summary);
    if (finished.status === 'failed') summary.note = `run failed: ${String(finished.error ?? '').slice(0, 160)}`;

    // Prompts actually sent to the model must be fully rendered and non-empty.
    for (const call of stubCalls.prompts) {
      if (call.prompt.includes('{{')) summary.promptIssues.push(`prompt still has {{: ${call.prompt.slice(0, 120)}`);
      if (!call.prompt.trim()) summary.promptIssues.push('empty prompt sent to model');
    }
    // Inbox messages written by this run must not carry unresolved references.
    const inbox = await rows<{ title: string; body: string }>(t.db, 'SELECT title, body FROM inbox_items WHERE run_id=$1', [started.body.runId]);
    for (const item of inbox) if (`${item.title}${item.body}`.includes('{{')) summary.inboxIssues.push(item.title);

    expect(summary.promptIssues).toEqual([]);
    expect(summary.inboxIssues).toEqual([]);
    expect(summary.broken).toEqual([]);
  }, 120_000);
});
