import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBrief } from '../../apps/server/src/brief/brief.js';
import { setupTestApp, type TestApp } from './helpers.js';

// No network: every source is answered by a fake fetcher; the model is stubbed (no real model calls).
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM maps');
});

const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'fake', effort: null }, durationMs: 1 });

const rss = (title: string, link: string, date = new Date(Date.now() - 86_400_000).toUTCString()) => `<?xml version="1.0"?><rss><channel><item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${date}</pubDate><description>&lt;p&gt;Short &amp; useful.&lt;/p&gt;</description></item><item><title>Old post</title><link>${link}-old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item></channel></rss>`;
const fake = (async (url: string) => {
  const u = String(url);
  if (u.includes('hn.algolia.com') && u.includes('show_hn')) return Response.json({ hits: [] });
  if (u === 'https://github.com/trending') return new Response('', { headers: { 'content-type': 'text/html' } });
  if (u === 'https://arxiv.org/abs/2610.00001') return new Response('<html><main><p>nothing</p></main></html>', { headers: { 'content-type': 'text/html' } });
  if (u.includes('huggingface.co/papers/')) return new Response('<html><div id="app"></div></html>', { headers: { 'content-type': 'text/html' } });
  if (u.includes('hn.algolia.com')) return Response.json({ hits: [] });
  if (u.includes('api.github.com')) return Response.json({ items: [{ full_name: 'acme/agent', html_url: 'https://github.com/acme/agent', description: 'An agent runtime', stargazers_count: 4200, language: 'Rust', created_at: '2026-10-18T00:00:00Z' }] });
  if (u.includes('daily_papers')) return Response.json([]);
  if (u.includes('anthropic.com/news')) return new Response('');
  if (u.includes('anthropic.com/research')) return new Response('');
  if (u.includes('openai.com')) return new Response(rss('OpenAI ships agents', 'https://openai.com/index/agents'));
  if (u === 'https://github.com/acme/agent') return new Response(`<html><article><h1>acme/agent</h1>${'<p>It schedules tool calls in sandboxes and streams results back to the model. </p>'.repeat(12)}</article></html>`, { headers: { 'content-type': 'text/html' } });
  return new Response('not found', { status: 404 });
}) as unknown as typeof fetch;

type SynthBehaviour = { body?: unknown; throws?: boolean };

/**
 * Runs one full buildBrief with the model stubbed. The news and deep picks link to fixed candidates
 * (OpenAI ships agents as news = items[0], acme/agent as deep = items[1]). The synthesis call is identified by
 * its schema having `theme` and `forYou` in properties; its reply comes from `synth`.
 */
async function runBrief(synth: SynthBehaviour) {
  const prompts: { schema: boolean; prompt: string }[] = [];
  const synthPrompts: string[] = [];
  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    const isSynth = !!req.schema?.properties?.theme && !!req.schema?.properties?.forYou;
    prompts.push({ schema: isSynth, prompt: req.prompt ?? '' });
    if (isSynth) {
      synthPrompts.push(req.prompt ?? '');
      if (synth.throws) throw new Error('synthesis unavailable');
      return reply(synth.body ?? { theme: '综合主线' }) as any;
    }
    if (req.schema?.properties?.items?.items?.properties?.i) return reply({ items: [] }) as any;
    if (req.web) return reply({ items: [] }) as any;
    if (req.prompt.includes('只挑「新闻」')) {
      const ref = /\[(c\d+)\][^\n]*OpenAI ships agents/.exec(req.prompt)![1];
      return reply({ theme: '选择阶段主线', items: [{ ref, kind: 'news', keyword: 'OpenAI', headline: 'OpenAI 发布代理', what: 'w', why: 'y', action: 'a', level: '必看' }] }) as any;
    }
    const ref = /\[(c\d+)\][^\n]*acme\/agent/.exec(req.prompt)![1];
    return reply({ theme: '', items: [{ ref, kind: 'deep', keyword: 'Agent 运行时', headline: 'Agent 运行时', what: 'w', why: 'y', action: 'a', level: '值得看' }] }) as any;
  });
  const row = (await t.ctx.db.query("INSERT INTO daily_briefs(status) VALUES ('running') RETURNING id")).rows[0];
  await buildBrief(t.ctx.db, t.ctx.ai, row.id, { fetcher: fake, web: false });
  const b = (await t.call('GET', `/api/brief/${row.id}`)).body;
  spy.mockRestore();
  return { brief: b, synthPrompts, prompts };
}

async function makeMap(kind: 'life' | 'knowledge' | 'mind', title: string, description = '') {
  const res = await t.call('POST', '/api/maps', { kind, title, description });
  expect(res.status).toBe(200);
  const row = (await t.db.query<{ id: string }>('SELECT id FROM maps WHERE title=$1', [title])).rows[0];
  return { id: row!.id, title };
}

describe('brief forYou links', () => {
  it('lists both maps in the synthesis prompt and saves a valid link on the matching item', async () => {
    const alpha = await makeMap('life', 'Alpha 计划', '明年的副业规划');
    await makeMap('knowledge', 'Beta 研究', '读论文');
    const { brief, synthPrompts } = await runBrief({
      body: { theme: '主线', forYou: [{ item: 1, map: 'Alpha 计划', meaning: '这条新闻影响你的副业定价' }] },
    });
    expect(brief.status).toBe('done');
    expect(synthPrompts).toHaveLength(1);
    expect(synthPrompts[0]).toContain('Alpha 计划');
    expect(synthPrompts[0]).toContain('Beta 研究');
    expect(brief.items[0].forYou).toEqual({ mapId: alpha.id, mapTitle: 'Alpha 计划', meaning: '这条新闻影响你的副业定价' });
    expect(brief.items[1].forYou).toBeUndefined();
  });

  it('drops a link to an unknown map title, an out-of-range item and an empty meaning', async () => {
    await makeMap('life', 'Alpha 计划');
    const { brief } = await runBrief({
      body: {
        theme: '主线',
        forYou: [
          { item: 1, map: '不存在的地图', meaning: '有意义' },
          { item: 99, map: 'Alpha 计划', meaning: '有意义' },
          { item: 1, map: 'Alpha 计划', meaning: '   ' },
        ],
      },
    });
    expect(brief.status).toBe('done');
    expect(brief.items.length).toBeGreaterThan(0);
    for (const item of brief.items) expect(item.forYou).toBeUndefined();
  });

  it('matches a map title wrapped in 「」 and strips the brackets from mapTitle', async () => {
    const alpha = await makeMap('life', 'Alpha 计划');
    const { brief } = await runBrief({
      body: { theme: '主线', forYou: [{ item: 1, map: '「Alpha 计划」', meaning: '去检查定价假设' }] },
    });
    expect(brief.items[0].forYou).toEqual({ mapId: alpha.id, mapTitle: 'Alpha 计划', meaning: '去检查定价假设' });
  });

  it('lists no map section when there are no maps, and still finishes', async () => {
    const { brief, synthPrompts } = await runBrief({ body: { theme: '主线' } });
    expect(brief.status).toBe('done');
    expect(synthPrompts).toHaveLength(1);
    expect(synthPrompts[0]).not.toContain('读者的地图');
    for (const item of brief.items) expect(item.forYou).toBeUndefined();
  });

  it('does not list archived maps or invest maps in the prompt', async () => {
    const archived = await makeMap('life', '已归档的计划');
    expect((await t.call('PATCH', `/api/maps/${archived.id}`, { archived: true })).status).toBe(200);
    await t.db.query("INSERT INTO maps(kind,title,description) VALUES ('invest','投资组合观察','只给投资用')");
    await makeMap('mind', '活跃的思考');
    const { synthPrompts } = await runBrief({ body: { theme: '主线' } });
    expect(synthPrompts[0]).toContain('活跃的思考');
    expect(synthPrompts[0]).not.toContain('已归档的计划');
    expect(synthPrompts[0]).not.toContain('投资组合观察');
  });

  it('still finishes with the selection theme and no forYou when the synthesis call throws', async () => {
    await makeMap('life', 'Alpha 计划');
    const { brief } = await runBrief({ throws: true });
    expect(brief.status).toBe('done');
    expect(brief.theme).toBe('选择阶段主线');
    for (const item of brief.items) expect(item.forYou).toBeUndefined();
  });
});
