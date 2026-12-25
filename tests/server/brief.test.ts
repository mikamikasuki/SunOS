import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildBrief, capPool, deepText, investmentAnnouncement, shortKeyword, trustedUrl } from '../../apps/server/src/brief/brief.js';
import { collect, fetchSource, parseFeed, sources } from '../../apps/server/src/brief/sources.js';
import { today } from '../../apps/server/src/http.js';
import { setupTestApp, type TestApp } from './helpers.js';

// No network: every source is answered by a fake fetcher; the model is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });
const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'fake', effort: null }, durationMs: 1 });

const now = new Date('2026-10-24T12:00:00Z');
const rss = (title: string, link: string, date = 'Fri, 23 Oct 2026 10:00:00 GMT') => `<?xml version="1.0"?><rss><channel><item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${date}</pubDate><description>&lt;p&gt;Short &amp; useful.&lt;/p&gt;</description></item><item><title>Old post</title><link>${link}-old</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate></item></channel></rss>`;
const fake = (async (url: string) => {
  const u = String(url);
  if (u.includes('hn.algolia.com') && u.includes('show_hn')) return Response.json({ hits: [{ title: 'Show HN: A local vector store', url: 'https://example.com/vec', objectID: '11', points: 120, num_comments: 40, created_at: '2026-10-22T08:00:00Z', story_text: '<p>Built on SQLite.</p>' }] });
  if (u === 'https://github.com/trending') return new Response(`<article class="Box-row"><h2 class="h3 lh-condensed"><a data-x="1" href="/nvidia/openshell" class="Link">nvidia / openshell</a></h2><p class="col-9 color-fg-muted my-1">A sandboxed shell for agents</p><span itemprop="programmingLanguage">Rust</span> 1,234 stars today</article><article class="Box-row"><h2><a href="/a/b">x</a></h2></article>`, { headers: { 'content-type': 'text/html' } });
  if (u === 'https://arxiv.org/abs/2610.00001') return new Response(`<html><main><h1>Scaling test-time compute</h1>${'<p>We allocate more compute at inference by sampling and verifying candidate answers. </p>'.repeat(12)}</main></html>`, { headers: { 'content-type': 'text/html' } });
  if (u.includes('huggingface.co/papers/')) return new Response('<html><div id="app"></div></html>', { headers: { 'content-type': 'text/html' } });
  if (u.includes('hn.algolia.com')) return Response.json({ hits: [{ title: 'Show HN: A tiny inference server', url: 'https://example.com/infer', objectID: '9', points: 640, num_comments: 210, created_at: '2026-10-23T08:00:00Z' }] });
  if (u.includes('api.github.com')) return Response.json({ items: [{ full_name: 'acme/agent', html_url: 'https://github.com/acme/agent', description: 'An agent runtime', stargazers_count: 4200, language: 'Rust', created_at: '2026-10-18T00:00:00Z' }] });
  if (u.includes('daily_papers')) return Response.json([{ paper: { id: '2610.00001', title: 'Scaling test-time compute', summary: 'We show...', upvotes: 120 }, publishedAt: '2026-10-22T00:00:00Z' }]);
  if (u.includes('anthropic.com/news')) return new Response('<a href="/news/new-model">Announcements Oct 22, 2026 Introducing a new model We’re releasing a model that does more.</a><a href="/news/features">Features</a>');
  if (u.includes('anthropic.com/research')) return new Response('<a href="/research/interp">Interpretability Tracing thoughts in a model Oct 20, 2026</a>');
  if (u.includes('openai.com')) return new Response(rss('OpenAI ships agents', 'https://openai.com/index/agents'));
  if (u === 'https://github.com/acme/agent') return new Response(`<html><nav>menu</nav><article><h1>acme/agent</h1><p>A Rust runtime for agents with 4,200 stars in its first week.</p>${'<p>It schedules tool calls in sandboxes and streams results back to the model. </p>'.repeat(12)}<script>x()</script></article></html>`, { headers: { 'content-type': 'text/html' } });
  return new Response('not found', { status: 404 });
}) as unknown as typeof fetch;

describe('brief sources', () => {
  it('parses RSS and Atom with CDATA and entities', () => {
    expect(parseFeed(rss('A & B', 'https://x.org/a'))[0]).toMatchObject({ title: 'A & B', url: 'https://x.org/a', date: '2026-10-23', excerpt: 'Short & useful.' });
    expect(parseFeed('<feed><entry><title>T</title><link href="https://y.org/t"/><updated>2026-10-20T00:00:00Z</updated><summary>S</summary></entry></feed>')[0]).toMatchObject({ title: 'T', url: 'https://y.org/t', date: '2026-10-20', excerpt: 'S' });
  });

  it('collects in parallel, drops old items, reports failing sources and splits Anthropic headlines from blurbs', async () => {
    const r = await collect({ fetcher: fake, now });
    expect(r.stats.find((s) => s.id === 'sequoia')!.error).toBe('HTTP 404');
    const titles = r.candidates.map((c) => c.title);
    expect(titles).toContain('OpenAI ships agents');
    expect(titles).not.toContain('Old post');
    expect(titles).toContain('acme/agent');
    const a = r.candidates.find((c) => c.url === 'https://www.anthropic.com/news/new-model')!;
    expect(a.title).toBe('Introducing a new model');
    expect(a.date).toBe('2026-10-22');
    expect(a.excerpt).toContain('We’re releasing');
    expect(r.candidates.some((c) => c.url.endsWith('/news/features'))).toBe(false);
    expect(sources.length).toBeGreaterThanOrEqual(25);
  });

  it('reads GitHub Trending rows and Show HN posts as project candidates', async () => {
    const r = await collect({ fetcher: fake, now, only: ['trending', 'showhn'] });
    const tr = r.candidates.find((c) => c.source === 'trending')!;
    expect(tr).toMatchObject({ title: 'nvidia/openshell', url: 'https://github.com/nvidia/openshell', category: 'code', score: 1234 });
    expect(tr.excerpt).toContain('A sandboxed shell for agents');
    expect(r.candidates.filter((c) => c.source === 'trending')).toHaveLength(2);
    const sh = r.candidates.find((c) => c.source === 'showhn')!;
    expect(sh).toMatchObject({ title: 'Show HN: A local vector store', category: 'code' });
    expect(sh.excerpt).toContain('Built on SQLite.');
  });

  it('reads a Hugging Face paper from arXiv when its page renders in the browser', async () => {
    expect((await deepText({ url: 'https://huggingface.co/papers/2610.00001' }, fake)).length).toBeGreaterThan(800);
    expect(await deepText({ url: 'https://huggingface.co/papers/2610.99999' }, fake)).not.toContain('sampling');
  });
});

describe('brief pipeline', () => {
  it('accepts web items only from primary sources and reputable publishers', () => {
    expect(trustedUrl('https://techcrunch.com/2026/10/22/x')).toBe(true);
    expect(trustedUrl('https://www.anthropic.com/news/x')).toBe(true);
    expect(trustedUrl('https://hai.stanford.edu/ai-index')).toBe(true);
    expect(trustedUrl('https://www.nist.gov/news')).toBe(true);
    expect(trustedUrl('https://justainews.com/companies/x')).toBe(false);
    expect(trustedUrl('https://ascendants.in/x')).toBe(false);
    expect(trustedUrl('https://techcrunch.com.evil.io/x')).toBe(false);
    expect(trustedUrl('not a url')).toBe(false);
  });
  it('keeps keywords whole', () => {
    expect(shortKeyword('DeepSeek V4.1 Flash')).toBe('DeepSeek V4.1 Flash');
    expect(shortKeyword('Anthropic Agent Skills foundation')).toBe('Anthropic Agent');
    expect(shortKeyword('推理成本')).toBe('推理成本');
  });

  it('selects by ref so links come from the feeds, ignores unknown refs, and keeps web items only with links', async () => {
    const calls: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      calls.push(req);
      if (req.schema?.required?.length === 1 && req.schema.required[0] === 'theme') return reply({ theme: '**时代主线** 综合后的主线' }) as any;
      if (req.schema?.properties?.items?.items?.properties?.howItWorks) {
        const nums = [...req.prompt.matchAll(/【条目 (\d+)】/g)].map((m: any) => Number(m[1]));
        return reply({ items: nums.map((i: number) => ({ i, whatItIs: 'Agent 运行时', problem: '跑 Agent 很贵', howItWorks: '用 Rust 写的调度器把工具调用放进沙箱', principles: ['隔离换安全'], business: '开源，托管收费', difference: '比 Python 方案快', learnFirst: ['沙箱'], sunTake: '基础设施是增量' })) }) as any;
      }
      if (req.schema?.properties?.items?.items?.properties?.i) {
        const nums = [...req.prompt.matchAll(/【条目 (\d+)】/g)].map((m: any) => Number(m[1]));
        return reply({ items: nums.map((i: number) => ({ i, summary: `摘要${i}`, details: ['细节一', '细节二'], background: '背景', impact: [{ who: '开发者', how: '多一个选择' }], counterpoint: '还需要验证' })) }) as any;
      }
      if (req.web) return reply({ items: [{ title: 'YC Demo Day highlights', url: 'https://www.ycombinator.com/blog/demo-day', source: 'YC', date: today(), keyword: '路演日', category: 'capital', headline: 'h', what: 'w', why: 'y', action: 'a' }, { title: 'no link', url: 'not a url', source: 'x', keyword: 'k', category: 'capital', headline: 'h', what: 'w', why: 'y', action: 'a' }] }) as any;
      if (req.prompt.includes('只挑「新闻」')) return reply({ theme: '推理成本在降', items: [] }) as any;
      const ref = /\[(c\d+)\][^\n]*acme\/agent/.exec(req.prompt)![1];
      return reply({ theme: '', items: [{ ref, kind: 'deep', keyword: 'Agent 运行时', headline: '一个 Agent 运行时一周 4200 星', what: 'Rust 写的', why: '增量在应用层', action: '读一下 README', level: '必看' }, { ref: 'c999', keyword: 'x', headline: 'x', what: 'x', why: 'x', action: 'x', level: '必看' }] }) as any;
    });
    const row = (await t.ctx.db.query("INSERT INTO daily_briefs(status) VALUES ('running') RETURNING id")).rows[0];
    await buildBrief(t.ctx.db, t.ctx.ai, row.id, { fetcher: fake });
    const b = (await t.call('GET', `/api/brief/${row.id}`)).body;
    expect(b.status).toBe('done');
    expect(b.theme).toBe('**时代主线** 综合后的主线');
    expect(b.items.map((i: any) => i.url)).toEqual(['https://github.com/acme/agent', 'https://www.ycombinator.com/blog/demo-day']);
    expect(b.items[0]).toMatchObject({ keyword: 'Agent 运行时', sourceLabel: 'GitHub 新项目', level: '必看', category: 'code' });
    expect(b.items[1]).toMatchObject({ fromWeb: true, category: 'capital' });
    expect(calls[0].system).toContain('信息差');
    const deepPick = calls.find((c) => c.prompt?.includes('只挑「项目与原理」'));
    expect(deepPick.prompt).toContain('acme/agent');
    expect(deepPick.prompt).not.toContain('Old post');
    expect(b.items[0]).toMatchObject({ kind: 'deep', howItWorks: '用 Rust 写的调度器把工具调用放进沙箱', principles: ['隔离换安全'], sunTake: '基础设施是增量', grounded: true });
    expect(b.items[1]).toMatchObject({ kind: 'news', summary: '摘要1', grounded: false });
    const synth = calls.find((c) => c.schema?.required?.length === 1 && c.schema.required[0] === 'theme');
    expect(synth.prompt).toContain('[项目与原理] 一个 Agent 运行时一周 4200 星');
    const enrichCalls = calls.map((c, i) => [c, i] as const).filter(([c]) => c.schema?.properties?.items?.items?.properties?.i);
    const all = enrichCalls.map(([c]) => c.prompt).join('\n');
    expect(all).toContain('A Rust runtime for agents');
    expect(all).not.toContain('menu');
    expect(all).toContain('原文：未能读取');
    // The picked items are written up before the web pass, so they can be read while it runs.
    const webAt = calls.findIndex((c) => c.web);
    expect(enrichCalls[0][1]).toBeLessThan(webAt);
    expect(enrichCalls.at(-1)![1]).toBeGreaterThan(webAt);
    expect(calls[1].prompt).toContain('acme/agent');
    expect(b.stats.sources.length).toBeGreaterThanOrEqual(25);
    spy.mockRestore();
  });

  it('a deep pick whose page cannot be read is left out instead of filling the news column', async () => {
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      if (req.schema?.required?.length === 1 && req.schema.required[0] === 'theme') return reply({ theme: '主线' }) as any;
      if (req.schema?.properties?.items?.items?.properties?.i) return reply({ items: [] }) as any;
      if (req.web) return reply({ items: [] }) as any;
      if (req.prompt.includes('只挑「新闻」')) return reply({ theme: '', items: [] }) as any;
      const refs = ['acme/agent', 'OpenAI ships agents'].map((t) => new RegExp(`\\[(c\\d+)\\][^\\n]*${t.replace('/', '\\/')}`).exec(req.prompt)?.[1]).filter(Boolean);
      return reply({ theme: '', items: refs.map((ref) => ({ ref, kind: 'deep', keyword: 'k', headline: String(ref), what: 'w', why: 'y', action: 'a', level: '值得看' })) }) as any;
    });
    const row = (await t.ctx.db.query("INSERT INTO daily_briefs(status) VALUES ('running') RETURNING id")).rows[0];
    await buildBrief(t.ctx.db, t.ctx.ai, row.id, { fetcher: fake });
    const b = (await t.call('GET', `/api/brief/${row.id}`)).body;
    const kinds = Object.fromEntries(b.items.map((i: any) => [i.url, i.kind]));
    expect(kinds['https://github.com/acme/agent']).toBe('deep');
    expect(kinds['https://openai.com/index/agents']).toBeUndefined();
    expect(b.items.filter((i: any) => i.kind === 'news')).toHaveLength(0);
    spy.mockRestore();
  });

  it('the route refuses a second run while one is in progress, and latest returns the last finished brief too', async () => {
    await t.ctx.db.query("INSERT INTO daily_briefs(status) VALUES ('running')");
    expect((await t.call('POST', '/api/brief/generate', {})).status).toBe(409);
    const l = (await t.call('GET', '/api/brief/latest')).body;
    expect(l.latest.status).toBe('running');
    expect(l.done.status).toBe('done');
  });
});

describe('history', () => {
  it('lists finished issues newest first with their lead keywords', async () => {
    await t.ctx.db.query(`INSERT INTO daily_briefs(day,status,items,created_at) VALUES
      ('2026-10-20','done','[{"keyword":"旧一"},{"keyword":"旧二"}]', now() - interval '3 days'),
      ('2026-10-22','done','[{"keyword":"新一"},{"keyword":"新二"},{"keyword":"新三"},{"keyword":"新四"},{"keyword":"新五"}]', now() - interval '1 day'),
      ('2026-10-23','failed','[]', now())`);
    const h = (await t.call('GET', '/api/brief/history?limit=50')).body.items;
    const mine = h.filter((x: any) => ['2026-10-20', '2026-10-22'].includes(x.day));
    expect(mine.map((x: any) => x.day)).toEqual(['2026-10-22', '2026-10-20']);
    expect(mine[0]).toMatchObject({ count: 5, keywords: ['新一', '新二', '新三', '新四'] });
    expect(h.some((x: any) => x.day === '2026-10-23' && x.count === 0)).toBe(false);
  });
});

describe('restart cleanup', () => {
  it('marks a brief left running by a previous process as failed when the app starts', async () => {
    const id = (await t.ctx.db.query("INSERT INTO daily_briefs(status) VALUES ('running') RETURNING id")).rows[0].id;
    const { createApp } = await import('../../apps/server/src/app.js');
    const { app, ctx } = await createApp({ db: t.ctx.db });
    await app.ready();
    ctx.engine.stopScheduler();
    await app.close();
    expect((await t.call('GET', `/api/brief/${id}`)).body).toMatchObject({ status: 'failed', error: '服务重启，这一期没有生成完，请重新生成' });
  });
});

describe('brief candidate selection', () => {
  it('caps the pool by trimming the largest sources, so sources listed last are kept', () => {
    const list = [...Array.from({ length: 10 }, (_, i) => ({ source: 'big', i })), ...Array.from({ length: 3 }, (_, i) => ({ source: 'last', i }))];
    const kept = capPool(list, 8);
    expect(kept).toHaveLength(8);
    expect(kept.filter((c) => c.source === 'last')).toHaveLength(3);
    expect(kept.map((c) => c.source)).toEqual([...Array(5).fill('big'), ...Array(3).fill('last')]);
    expect(capPool(list, 20)).toBe(list);
  });

  it('recognises investment announcements but not essays', () => {
    expect(['Partnering with Blacksmith', 'Investing in Phaze', 'Why we invested in Acme'].every((t) => investmentAnnouncement.test(t))).toBe(true);
    expect(['The Exploit Was the Bottleneck', 'Is Private Equity Cooked?'].some((t) => investmentAnnouncement.test(t))).toBe(false);
  });

  it('drops feed posts dated after today and YC hiring stories', async () => {
    const now = new Date('2026-11-05T12:00:00Z');
    const rss = (items: [string, string][]) => `<rss><channel>${items.map(([title, date]) => `<item><title>${title}</title><link>https://example.com/${encodeURIComponent(title)}</link><pubDate>${new Date(date).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`;
    const fake = (async () => new Response(rss([['How Ana became founding engineer at Kalpa', '2026-11-01'], ['Demo Day highlights', '2026-11-02'], ['Partnering with Edelbyte', '2026-11-11']]), { headers: { 'content-type': 'application/rss+xml' } })) as unknown as typeof fetch;
    const yc = sources.find((s) => s.id === 'yc')!;
    expect((await fetchSource(yc, { fetcher: fake, now })).map((c) => c.title)).toEqual(['Demo Day highlights']);
    const sequoia = sources.find((s) => s.id === 'sequoia')!;
    expect((await fetchSource(sequoia, { fetcher: fake, now })).map((c) => c.title)).toEqual(['How Ana became founding engineer at Kalpa', 'Demo Day highlights']);
  });
});
