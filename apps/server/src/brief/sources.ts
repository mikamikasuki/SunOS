import { feedBlocks, feedField, feedLink } from '../xml-feed.js';
import { publicFetch } from '../public-fetch.js';
/**
 * Sources for the 孙学日报. Only high-signal, public, crawl-permitted feeds and APIs; each item keeps its own link,
 * date and a short excerpt (no full text is stored). Fetchers run in parallel with a timeout; a failing source is
 * reported and skipped.
 */

export type BriefCategory = 'labs' | 'capital' | 'papers' | 'code' | 'community' | 'analysis' | 'research' | 'china';
export interface Candidate { source: string; sourceLabel: string; category: BriefCategory; title: string; url: string; date: string | null; excerpt: string; score?: number }
export interface Source { id: string; label: string; category: BriefCategory; kind: 'rss' | 'hn' | 'showhn' | 'github' | 'trending' | 'hfpapers' | 'anthropic'; url: string; days: number; max: number }

export const categoryLabel: Record<BriefCategory, string> = {
  labs: 'AI 实验室', capital: '资本与创业', papers: '论文', code: '开源项目', community: '技术社区', analysis: '深度分析', research: '机构研报', china: '中文前沿',
};

export const sources: Source[] = [
  { id: 'anthropic', label: 'Anthropic', category: 'labs', kind: 'anthropic', url: 'https://www.anthropic.com', days: 21, max: 6 },
  { id: 'openai', label: 'OpenAI', category: 'labs', kind: 'rss', url: 'https://openai.com/news/rss.xml', days: 14, max: 6 },
  { id: 'deepmind', label: 'Google DeepMind', category: 'labs', kind: 'rss', url: 'https://deepmind.google/blog/rss.xml', days: 21, max: 4 },
  { id: 'googleai', label: 'Google AI', category: 'labs', kind: 'rss', url: 'https://blog.google/technology/ai/rss/', days: 14, max: 4 },
  { id: 'hfblog', label: 'Hugging Face', category: 'labs', kind: 'rss', url: 'https://huggingface.co/blog/feed.xml', days: 14, max: 4 },
  { id: 'a16z', label: 'a16z', category: 'capital', kind: 'rss', url: 'https://a16z.substack.com/feed', days: 21, max: 5 },
  { id: 'sequoia', label: '红杉 Sequoia', category: 'capital', kind: 'rss', url: 'https://www.sequoiacap.com/feed/', days: 30, max: 5 },
  { id: 'yc', label: 'Y Combinator', category: 'capital', kind: 'rss', url: 'https://www.ycombinator.com/blog/rss', days: 30, max: 4 },
  { id: 'crunchbase', label: 'Crunchbase News', category: 'capital', kind: 'rss', url: 'https://news.crunchbase.com/feed/', days: 7, max: 8 },
  { id: 'techcrunch', label: 'TechCrunch Venture', category: 'capital', kind: 'rss', url: 'https://techcrunch.com/category/venture/feed/', days: 7, max: 8 },
  { id: 'hfpapers', label: 'Hugging Face 每日论文', category: 'papers', kind: 'hfpapers', url: 'https://huggingface.co/api/daily_papers', days: 7, max: 12 },
  { id: 'github', label: 'GitHub 新项目', category: 'code', kind: 'github', url: 'https://api.github.com/search/repositories', days: 14, max: 12 },
  { id: 'trending', label: 'GitHub Trending', category: 'code', kind: 'trending', url: 'https://github.com/trending', days: 1, max: 12 },
  { id: 'showhn', label: 'Show HN', category: 'code', kind: 'showhn', url: 'https://hn.algolia.com/api/v1/search', days: 7, max: 10 },
  { id: 'hn', label: 'Hacker News', category: 'community', kind: 'hn', url: 'https://hn.algolia.com/api/v1/search', days: 3, max: 15 },
  { id: 'semianalysis', label: 'SemiAnalysis', category: 'analysis', kind: 'rss', url: 'https://www.semianalysis.com/feed', days: 30, max: 4 },
  { id: 'stratechery', label: 'Stratechery', category: 'analysis', kind: 'rss', url: 'https://stratechery.com/feed/', days: 14, max: 4 },
  { id: 'latentspace', label: 'Latent Space', category: 'analysis', kind: 'rss', url: 'https://www.latent.space/feed', days: 21, max: 4 },
  { id: 'importai', label: 'Import AI', category: 'analysis', kind: 'rss', url: 'https://importai.substack.com/feed', days: 21, max: 3 },
  { id: 'interconnects', label: 'Interconnects', category: 'analysis', kind: 'rss', url: 'https://www.interconnects.ai/feed', days: 21, max: 3 },
  { id: 'oneuseful', label: 'One Useful Thing', category: 'analysis', kind: 'rss', url: 'https://www.oneusefulthing.org/feed', days: 30, max: 3 },
  { id: 'simonw', label: 'Simon Willison', category: 'analysis', kind: 'rss', url: 'https://simonwillison.net/atom/everything/', days: 5, max: 6 },
  { id: 'notboring', label: 'Not Boring', category: 'analysis', kind: 'rss', url: 'https://www.notboring.co/feed', days: 30, max: 3 },
  { id: 'pg', label: 'Paul Graham', category: 'analysis', kind: 'rss', url: 'https://paulgraham.com/rss.html', days: 120, max: 2 },
  { id: 'nber', label: 'NBER', category: 'research', kind: 'rss', url: 'https://www.nber.org/rss/new.xml', days: 14, max: 6 },
  { id: 'mckinsey', label: 'McKinsey', category: 'research', kind: 'rss', url: 'https://www.mckinsey.com/insights/rss', days: 21, max: 4 },
  { id: 'bis', label: 'BIS', category: 'research', kind: 'rss', url: 'https://www.bis.org/doclist/bis_fsi_publs.rss', days: 30, max: 3 },
  { id: 'owid', label: 'Our World in Data', category: 'research', kind: 'rss', url: 'https://ourworldindata.org/atom.xml', days: 30, max: 3 },
  { id: 'qbitai', label: '量子位', category: 'china', kind: 'rss', url: 'https://www.qbitai.com/feed', days: 4, max: 8 },
];

const UA = 'SunOS/1.0 (+local personal brief)';
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
const text = (s: string) => decode(s).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const toDate = (s: string | undefined | null) => { if (!s) return null; const d = new Date(decode(s).trim()); return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); };

/** RSS 2.0 and Atom, enough for these feeds: title, link, date and a short excerpt. */
export function parseFeed(xml: string) {
  const blocks = feedBlocks(xml);
  return blocks.map((b) => {
    const tag = (name: string) => feedField(b, name);
    const firstNonEmpty = (...names: string[]) => names.map(tag).find((value) => value?.trim());
    const link = tag('link')?.trim() || feedLink(b) || tag('guid') || '';
    return {
      title: text(tag('title') ?? ''),
      url: decode(link).trim(),
      date: toDate(firstNonEmpty('pubDate', 'published', 'updated', 'dc:date')),
      excerpt: text(firstNonEmpty('description', 'summary', 'content:encoded', 'content') ?? '').slice(0, 320),
    };
  }).filter((x) => x.title && /^https?:\/\//.test(x.url));
}

async function get(url: string, f: typeof fetch, signal?: AbortSignal, json = false) {
  const res = await (f === fetch ? publicFetch : f)(url, { headers: { 'user-agent': UA, accept: json ? 'application/json' : 'application/rss+xml, application/atom+xml, text/xml, text/html' }, signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return json ? res.json() : res.text();
}

const isoDaysAgo = (n: number, now: Date) => new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);

/** Preserve article identifiers in query strings and case-sensitive paths. */
export function canonicalBriefUrl(value: string) {
  try { return new URL(value).href; } catch { return value; }
}

const hiringStory = /^How .{1,80} (became|went from|joined)\b/i;

export async function fetchSource(s: Source, opts: { fetcher?: typeof fetch; signal?: AbortSignal; now?: Date } = {}): Promise<Candidate[]> {
  const f = opts.fetcher ?? fetch;
  const now = opts.now ?? new Date();
  const since = isoDaysAgo(s.days, now);
  const base = { source: s.id, sourceLabel: s.label, category: s.category };
  let items: Candidate[] = [];
  if (s.kind === 'rss') {
    // A post dated after today is scheduled but not readable yet; YC's blog is mostly hiring stories, not companies.
    const latest = isoDaysAgo(0, now);
    items = parseFeed(await get(s.url, f, opts.signal) as string)
      .filter((x) => (!x.date || (x.date >= since && x.date <= latest)) && !(s.id === 'yc' && hiringStory.test(x.title)))
      .map((x) => ({ ...base, ...x }));
  } else if (s.kind === 'hn') {
    const since2 = Math.floor(now.getTime() / 1000) - s.days * 86400;
    const data = await get(`${s.url}?tags=story&numericFilters=points>150,created_at_i>${since2}&hitsPerPage=40`, f, opts.signal, true) as { hits: { title: string; url?: string; objectID: string; points: number; num_comments: number; created_at: string }[] };
    items = data.hits.sort((a, b) => b.points - a.points).map((h) => ({ ...base, title: h.title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, date: h.created_at.slice(0, 10), excerpt: `${h.points} 分，${h.num_comments} 条评论；讨论：https://news.ycombinator.com/item?id=${h.objectID}`, score: h.points }));
  } else if (s.kind === 'showhn') {
    // Show HN: people presenting what they built, ranked by points over the last week.
    const since2 = Math.floor(now.getTime() / 1000) - s.days * 86400;
    const data = await get(`${s.url}?tags=show_hn&numericFilters=points>40,created_at_i>${since2}&hitsPerPage=40`, f, opts.signal, true) as { hits: { title: string; url?: string; objectID: string; points: number; num_comments: number; created_at: string; story_text?: string }[] };
    items = data.hits.sort((a, b) => b.points - a.points).map((h) => ({ ...base, title: h.title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`, date: h.created_at.slice(0, 10), excerpt: `${h.points} 分，${h.num_comments} 条评论。${text(h.story_text ?? '').slice(0, 200)}讨论：https://news.ycombinator.com/item?id=${h.objectID}`, score: h.points }));
  } else if (s.kind === 'trending') {
    // github.com/trending has no API; each repository is an <article class="Box-row">.
    const html = await get(s.url, f, opts.signal) as string;
    for (const row of html.split('<article class="Box-row"').slice(1)) {
      const repo = row.match(/<h2[^>]*>\s*<a[^>]*href="\/([^"/]+\/[^"/]+)"/)?.[1];
      if (!repo) continue;
      const desc = text(row.match(/<p class="col-9[^"]*">([\s\S]*?)<\/p>/)?.[1] ?? '');
      const today = Number((row.match(/([\d,]+) stars today/)?.[1] ?? '0').replace(/,/g, ''));
      const lang = text(row.match(/itemprop="programmingLanguage">([^<]+)</)?.[1] ?? '');
      items.push({ ...base, title: repo, url: `https://github.com/${repo}`, date: now.toISOString().slice(0, 10), excerpt: `今天新增 ${today} 星${lang ? `，${lang}` : ''}。${desc.slice(0, 240)}`, score: today });
    }
  } else if (s.kind === 'github') {
    const data = await get(`${s.url}?q=created:%3E${since}&sort=stars&order=desc&per_page=25`, f, opts.signal, true) as { items: { full_name: string; html_url: string; description: string | null; stargazers_count: number; language: string | null; created_at: string }[] };
    items = (data.items ?? []).map((r) => ({ ...base, title: r.full_name, url: r.html_url, date: r.created_at.slice(0, 10), excerpt: `${r.stargazers_count} 星${r.language ? `，${r.language}` : ''}。${(r.description ?? '').slice(0, 240)}`, score: r.stargazers_count }));
  } else if (s.kind === 'hfpapers') {
    const data = await get(`${s.url}?limit=50`, f, opts.signal, true) as { paper: { id: string; title: string; summary?: string; upvotes?: number; publishedAt?: string } ; publishedAt?: string }[];
    items = data.map((p) => ({ ...base, title: p.paper.title, url: `https://huggingface.co/papers/${p.paper.id}`, date: (p.publishedAt ?? p.paper.publishedAt ?? '').slice(0, 10) || null, excerpt: `${p.paper.upvotes ?? 0} 个赞同。${(p.paper.summary ?? '').replace(/\s+/g, ' ').slice(0, 260)}`, score: p.paper.upvotes ?? 0 }))
      .filter((x) => !x.date || x.date >= since).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  } else if (s.kind === 'anthropic') {
    // No feed: read the article links from the news and research index pages (robots.txt allows it).
    const seen = new Set<string>();
    for (const path of ['/news', '/research']) {
      const html = await get(`${s.url}${path}`, f, opts.signal) as string;
      for (const m of html.matchAll(/<a[^>]+href="(\/(?:news|research)\/[a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
        const url = `${s.url}${m[1]}`;
        const title = text(m[2]).replace(/\b(Announcements|Product|Policy|Research|Interpretability|Alignment|Societal Impacts|Economic Research|Frontier Red Team)\b/g, ' ').replace(/[A-Z][a-z]{2} \d{1,2}, \d{4}/g, ' ').replace(/\s+/g, ' ').trim();
        const date = toDate(text(m[2]).match(/[A-Z][a-z]{2} \d{1,2}, \d{4}/)?.[0]);
        // Index cards run the headline into its blurb; the blurb starts with a sentence like "We're…" or "Today…".
        const cut = title.search(/\s(?=(We['’]re|We are|We['’]ve|We have|Today|Our |This |In this|Claude )\b)/);
        const head = (cut > 8 ? title.slice(0, cut) : title).trim();
        const blurb = cut > 8 ? title.slice(cut).trim() : '';
        if (!head || head.length < 8 || head.split(' ').length < 2 || seen.has(url) || /^\/(news|research)\/(announcements|team|features|.*page)$/.test(m[1])) continue;
        seen.add(url);
        if (date && date < since) continue;
        items.push({ ...base, title: head.slice(0, 160), url, date, excerpt: blurb.slice(0, 300) || (path === '/research' ? 'Anthropic 研究' : 'Anthropic 新闻') });
      }
    }
  }
  return items.slice(0, s.max);
}

/** Everything in parallel; returns the candidates and, per source, how many came back or why it failed. */
export async function collect(opts: { fetcher?: typeof fetch; signal?: AbortSignal; now?: Date; only?: string[] } = {}) {
  const list = sources.filter((s) => !opts.only || opts.only.includes(s.id));
  const results = await Promise.all(list.map(async (s) => {
    try { return { s, items: await fetchSource(s, opts), error: null as string | null }; }
    catch (e) { return { s, items: [] as Candidate[], error: (e as Error).message }; }
  }));
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const r of results) for (const c of r.items) {
    const key = canonicalBriefUrl(c.url);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(c);
  }
  return { candidates, stats: results.map((r) => ({ id: r.s.id, label: r.s.label, category: r.s.category, count: r.items.length, error: r.error })) };
}
