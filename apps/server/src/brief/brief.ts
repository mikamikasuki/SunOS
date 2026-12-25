/**
 * 孙学日报: collect candidates from the curated sources, then one model call picks the few that matter and explains
 * them through the 孙学 lens (增量、信息差、价值断点、时代变化); an optional web call adds what has no feed (demo days,
 * conferences, large rounds, institutional reports). Selected items cite candidates by ref, so titles, links, sources
 * and dates always come from the fetched data, never from the model.
 */
import { personalProfileAbout } from '../personal-profile.js';
import type { AiService, ModelRef } from '../ai/index.js';
import type { Db } from '../db.js';
import { addDays, isCalendarDate, today } from '../http.js';
import { canonicalBriefUrl, categoryLabel, collect, type BriefCategory, type Candidate } from './sources.js';
import { publicFetchStreaming } from '../public-fetch.js';
import { beliefEvidence, openBeliefs } from './belief-evidence.js';

export interface BriefItem {
  keyword: string; category: BriefCategory; headline: string; what: string; why: string; action: string; level: '必看' | '值得看';
  title: string; url: string; source: string; sourceLabel: string; date: string | null; fromWeb?: boolean;
  /** Set by the synthesis step when this item bears on one of the reader's maps: what it means for that plan. */
  forYou?: { mapId: string; mapTitle: string; meaning: string };
  /** Filled by the enrich step from the article itself; `grounded` is false when the page could not be read. */
  summary?: string; details?: string[]; background?: string; impact?: { who: string; how: string }[]; counterpoint?: string; grounded?: boolean;
  /** news: what happened. deep: a project, paper or technology worth understanding, explained from its own page. */
  kind?: 'news' | 'deep';
  /** A deep pick whose page could not be read and that had no room in the news column; removed before saving. */
  dropped?: boolean;
  enrichState?: 'running' | 'done' | 'failed'; enrichError?: string;
  enrichErrorCategory?: 'source_unreadable' | 'rate_limited' | 'schema' | 'provider' | 'invalid_output' | 'other';
  whatItIs?: string; problem?: string; howItWorks?: string; principles?: string[]; business?: string; difference?: string; learnFirst?: string[]; sunTake?: string;
}

const UA = 'SunOS/1.0 (+local personal brief)';

/** Readable text of an article page, enough for a summary; nothing of it is stored. */
async function articlePrefix(response: Response, limit: number) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let length = 0, complete = false;
  try {
    while (length < limit) {
      const part = await reader.read();
      if (part.done) { complete = true; chunks.push(decoder.decode()); break; }
      const text = decoder.decode(part.value, { stream: true }).slice(0, limit - length);
      chunks.push(text); length += text.length;
    }
    return chunks.join('');
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readArticle(url: string, fetcher: typeof fetch = fetch, limit = 6000) {
  try {
    const res = await (fetcher === fetch ? publicFetchStreaming : fetcher)(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' }, signal: AbortSignal.timeout(12_000) });
    if (!res.ok || !/html|text/.test(res.headers.get('content-type') ?? 'text/html')) { await res.body?.cancel().catch(() => {}); return ''; }
    // Keep the existing summary prefix while releasing the unread body immediately.
    // Explicitly requesting longer text expands the source window; Infinity reads the complete document.
    const html = await articlePrefix(res, Math.max(600_000, limit * 4));
    const body = html.match(/<article[\s\S]*?<\/article>/i)?.[0] ?? html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html;
    return body.replace(/<(script|style|noscript|svg|nav|footer|header|aside|form)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|li|h[1-6]|div)>/gi, '\n').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
      .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, limit);
  } catch { return ''; }
}

/**
 * The text a deep explainer is written from. Hugging Face paper pages render in the browser, so papers are read from
 * arXiv; a Show HN post without a link is read from its discussion page.
 */
export async function deepText(item: { url: string }, fetcher: typeof fetch = fetch) {
  const text = await readArticle(item.url, fetcher, 12000);
  if (text.length >= 800) return text;
  const paper = item.url.match(/huggingface\.co\/papers\/(\d{4}\.\d{4,5})/)?.[1];
  if (paper) { const abs = await readArticle(`https://arxiv.org/abs/${paper}`, fetcher, 12000); if (abs.length > text.length) return abs; }
  return text;
}

const enrichSchema = {
  type: 'object', required: ['items'],
  properties: { items: { type: 'array', items: { type: 'object', required: ['i', 'summary', 'details', 'background', 'impact', 'counterpoint'], properties: {
    i: { type: 'integer', description: '条目编号，原样照抄' },
    summary: { type: 'string', description: '4-6 句：这件事完整讲清楚，带数字、机构、时间' },
    details: { type: 'array', items: { type: 'string' }, description: '3-5 条关键细节：数字、技术点、条款、名单；只写原文里有的' },
    background: { type: 'string', description: '1-3 句：为什么是现在发生，之前是什么情况' },
    impact: { type: 'array', items: { type: 'object', required: ['who', 'how'], properties: { who: { type: 'string', description: '如创业者、开发者、求职者、投资者、普通用户' }, how: { type: 'string' } } }, description: '2-3 类人分别受什么影响' },
    counterpoint: { type: 'string', description: '1-2 句：反方观点、不确定性或需要等待验证的地方' },
  } } } },
};

const categories = Object.keys(categoryLabel) as BriefCategory[];

function classifyEnrichError(error: unknown): BriefItem['enrichErrorCategory'] {
  const structured = error && typeof error === 'object' ? error as { code?: unknown; name?: unknown; message?: unknown } : {};
  const code = typeof structured.code === 'string' ? structured.code : '';
  const name = typeof structured.name === 'string' ? structured.name : '';
  const message = typeof structured.message === 'string' ? structured.message : '';
  const signals = `${code} ${name} ${message}`.toLowerCase();
  if (/rate.?limit|too many requests|\b429\b|resource_exhausted/.test(signals)) return 'rate_limited';
  if (/schema|validation|invalid.?argument|\b400\b/.test(signals)) return 'schema';
  if (/provider|api.?error|overloaded|\b5\d\d\b|authentication|permission|credential/.test(signals)) return 'provider';
  return 'other';
}

const enrichErrorLabel: Record<NonNullable<BriefItem['enrichErrorCategory']>, string> = {
  source_unreadable: '未能读取原文', rate_limited: '服务请求频率受限', schema: '返回格式不符合要求', provider: '扩写服务暂不可用',
  invalid_output: '模型返回条目不完整或重复', other: '扩写未能完成',
};

/**
 * Web-search items must come from publishers with a reporting standard or from the primary source itself; the model
 * otherwise reaches for aggregator sites that copy press releases or invent rounds.
 */
const trusted = ['techcrunch.com', 'bloomberg.com', 'reuters.com', 'ft.com', 'wsj.com', 'theinformation.com', 'axios.com', 'cnbc.com', 'nytimes.com', 'economist.com', 'fortune.com', 'theverge.com', 'wired.com', 'arstechnica.com',
  'crunchbase.com', 'sifted.eu', 'latepost.com', '36kr.com', 'caixin.com', 'jiemian.com', 'qbitai.com', 'jiqizhixin.com',
  'ycombinator.com', 'a16z.com', 'sequoiacap.com', 'lightspeed.com', 'accel.com', 'greylock.com', 'benchmark.com', 'kleinerperkins.com', 'foundersfund.com',
  'anthropic.com', 'openai.com', 'deepmind.google', 'blog.google', 'ai.google', 'research.google', 'ai.meta.com', 'about.fb.com', 'microsoft.com', 'nvidia.com', 'apple.com', 'mistral.ai', 'deepseek.com', 'moonshot.cn', 'x.ai',
  'arxiv.org', 'github.com', 'huggingface.co', 'epoch.ai', 'hai.stanford.edu', 'mckinsey.com', 'goldmansachs.com', 'morganstanley.com', 'jpmorgan.com', 'imf.org', 'bis.org', 'worldbank.org', 'oecd.org', 'nber.org', 'brookings.edu', 'semianalysis.com', 'stratechery.com'];
export function trustedUrl(url: string) {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return false; }
  return /\.(gov|edu)(\.[a-z]{2})?$/.test(host) || host.endsWith('.gov.cn') || trusted.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Keywords sit in fixed-width chips: keep up to 20 characters, cutting at a word boundary rather than mid-word. */
export function shortKeyword(k: string) {
  const s = String(k ?? '').trim();
  if (s.length <= 20) return s;
  const cut = s.slice(0, 20);
  const space = cut.lastIndexOf(' ');
  return (space >= 6 ? cut.slice(0, space) : cut).trim();
}

const deepSchema = {
  type: 'object', required: ['items'],
  properties: { items: { type: 'array', items: { type: 'object', required: ['i', 'whatItIs', 'howItWorks', 'principles', 'learnFirst', 'sunTake'], properties: {
    i: { type: 'integer', description: '条目编号，原样照抄' },
    whatItIs: { type: 'string', description: '一句话：它是什么，给谁用' },
    problem: { type: 'string', description: '2-4 句：它解决什么问题，这个问题为什么现在才值得解决（技术、成本、需求哪里变了）' },
    howItWorks: { type: 'string', description: '5-9 句：核心原理和实现方式，讲清楚机制、关键组件、数据流或算法，让懂一点技术的人能复述；只写原文能支持的' },
    principles: { type: 'array', items: { type: 'string' }, description: '3-5 条底层逻辑或可迁移的知识：这件事背后成立的道理，换个场景也能用' },
    business: { type: 'string', description: '2-3 句：谁会用、谁付钱、怎么增长；论文或纯技术项目写它会被怎样用起来' },
    difference: { type: 'string', description: '2-3 句：和已有方案相比，新在哪里，代价是什么' },
    learnFirst: { type: 'array', items: { type: 'string' }, description: '想真正弄懂它要先懂的 2-4 个概念' },
    sunTake: { type: 'string', description: '孙学视角 3-5 句：它踩中了哪个时代增量、信息差或价值断点；普通人怎样借它的势（学会它、用上它、做它的周边），以及要防的坑' },
  } } } },
};

const synthSchema = {
  type: 'object', required: ['theme'],
  properties: {
    // Which items bear on what the reader is working on (their maps), and what that changes for them: 时代 × 处境.
    // Optional, and only for real links; an unrelated day leaves it empty.
    forYou: { type: 'array', description: '只在条目和读者正在做的事（下面列出的地图）真的有关时填写，最多 4 条；没有真实关联就留空，不要硬凑', items: { type: 'object', required: ['item', 'map', 'meaning'], properties: {
      item: { type: 'integer', description: '条目编号（上面列表里的序号）' },
      map: { type: 'string', description: '相关地图的标题，原样照抄' },
      meaning: { type: 'string', description: '1-2 句：这件事对这张地图里的计划或判断意味着什么，读者因此该做什么或重新检查什么' },
    } } },
    theme: { type: 'string', description: 'Markdown，400-700 字，按小标题写：**时代主线**（这些信息合起来说明什么）、**增量在哪里**、**信息差**（多数人还没意识到的）、**这周能做的三件事**（编号列表，具体到动作）、**要防的坑**。每部分用完整的段落或列表，点名引用具体条目。' } },
};

const pickSchema = {
  type: 'object', required: ['theme', 'items'],
  properties: {
    theme: { type: 'string', description: '今天的主线，150-250 字：这些信息合在一起说明时代正在往哪里走，普通人的机会和风险在哪里' },
    items: {
      type: 'array', description: '条数按提示要求，只挑真正高质量、有影响力的；营销稿、融资通稿里没有新信息的、学术界自说自话的都不选',
      items: { type: 'object', required: ['ref', 'kind', 'keyword', 'headline', 'what', 'why', 'action', 'level'], properties: {
        ref: { type: 'string', description: '候选编号，原样照抄，如 c12' },
        kind: { type: 'string', enum: ['news', 'deep'], description: 'news=发生了什么（发布、融资、政策、事件）；deep=值得弄懂的项目、论文、技术或研究（开源项目、新公司在做的东西、技术报告、有影响力的论文），重点是它怎么做到的' },
        keyword: { type: 'string', description: '2-8 个字的关键词，用于首页卡片，例如「推理成本」「Agent 浏览器」「红杉 AI 原生」' },
        headline: { type: 'string', description: '一句中文标题，写清发生了什么' },
        what: { type: 'string', description: '1-2 句：具体内容，带数字、机构和时间' },
        why: { type: 'string', description: '孙学洞察 1-3 句：这是不是时代增量、有没有信息差或价值断点、谁会因此赢或输' },
        action: { type: 'string', description: '读者一个人今天就能做完的一件小事，动词开头；不要假设读者有团队、公司或业务' },
        level: { type: 'string', enum: ['必看', '值得看'] },
      } },
    },
  },
};

const webSchema = {
  type: 'object', required: ['items'],
  properties: { items: { type: 'array', items: { type: 'object', required: ['title', 'url', 'source', 'keyword', 'category', 'headline', 'what', 'why', 'action'], properties: {
    title: { type: 'string' }, url: { type: 'string', description: '原文链接，必须真实可访问' }, source: { type: 'string' }, date: { type: 'string', description: 'YYYY-MM-DD' },
    kind: { type: 'string', enum: ['news', 'deep'], description: '路演日、大会上的项目和研报写 deep，融资和事件写 news' }, keyword: { type: 'string' }, category: { type: 'string', enum: categories }, headline: { type: 'string' }, what: { type: 'string' }, why: { type: 'string' }, action: { type: 'string' },
  } } } },
};

const lens = `你用孙学的眼光筛选信息：只关心能改变格局的东西。判断标准：
- 时代增量：哪些技术、市场、人群正在快速变大；
- 信息差：大多数人还不知道、但半年后会变成常识的东西；
- 价值断点：供需没有连上、知识没有产品化、旧流程又贵又慢的地方；
- 硬信号优先：真实的产品发布、技术报告、开源代码、真金白银的融资、可复现的数据。宣传稿、观点空洞的长文、只为发论文的增量工作不选。
- 长期价值：只是热闹、读完不会让人多懂一个机制或多一个机会的热点（八卦、情绪化争论、短期涨跌）不选。
- 不跟共识：所有媒体都在重复的同一个结论，只有在出现了新的事实时才选，并写出这个新事实；一致看好或一致看衰时，写出反方最有力的一条依据。
- 认清不可逆的趋势：涉及被技术替代、需求萎缩的方向时直说，不替旧做法辩护。
写作要具体：写出数字、机构、时间，不写套话。`;

async function setRow(db: Db, id: string, patch: Record<string, unknown>) {
  const keys = Object.keys(patch);
  await db.query(`UPDATE daily_briefs SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [id, ...keys.map((k) => (typeof patch[k] === 'object' && patch[k] !== null ? JSON.stringify(patch[k]) : patch[k]))]);
}

export interface BriefOptions { model?: ModelRef | null; web?: boolean; fetcher?: typeof fetch }

export async function enrichBriefItems(db: Db, ai: AiService, id: string, items: BriefItem[], indices: number[], opts: BriefOptions = {}, retry = false) {
    const texts = new Map(await Promise.all(indices.map(async (i) => [i, items[i].kind === 'deep' ? await deepText(items[i], opts.fetcher) : items[i].source === 'hn' && /news\.ycombinator\.com/.test(items[i].url) ? '' : await readArticle(items[i].url, opts.fetcher, 6000)] as const)));
    // A deep explainer needs the project's own page. Without enough readable text the item is left out; it no longer
    // moves to the news column, which used to fill news to 9 while the projects column shrank to two or three.
    const drop = new Set<number>();
    const unreadable = new Set<number>();
    let readableDeep = items.filter((x, j) => x.kind === 'deep' && !x.dropped && !indices.includes(j)).length;
    for (const i of indices) {
      if (items[i].kind !== 'deep') continue;
      if (retry) {
        if (!(texts.get(i) ?? '').trim()) {
          unreadable.add(i);
          items[i] = { ...items[i], dropped: false, enrichState: 'failed', enrichErrorCategory: 'source_unreadable', enrichError: enrichErrorLabel.source_unreadable };
        }
        continue;
      }
      // Up to 14 readable deep items stay; extra readable ones (the selection over-picks) are left out.
      if ((texts.get(i) ?? '').length >= 800 && ++readableDeep <= 14) continue;
      drop.add(i);
    }
    for (const i of drop) items[i] = { ...items[i], dropped: true };
    // News and deep items get different write-ups, so each batch holds one kind; deep items go three per call.
    const batches: number[][] = [];
    for (const kind of ['deep', 'news'] as const) {
      const of = indices.filter((i) => !items[i].dropped && !unreadable.has(i) && (items[i].kind ?? 'news') === kind);
      const size = kind === 'deep' ? 3 : 4;
      for (let k = 0; k < of.length; k += size) batches.push(of.slice(k, k + size));
    }
    let next = 0;
    const worker = async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        const deep = items[batch[0]].kind === 'deep';
        for (const i of batch) items[i] = { ...items[i], enrichState: 'running', enrichError: undefined, enrichErrorCategory: undefined };
        await setRow(db, id, { items });
        try {
          const received = new Set<number>();
          const duplicates = new Set<number>();
          const r = await ai.generate({ feature: 'brief', model: opts.model, schema: deep ? deepSchema : enrichSchema, maxTokens: deep ? 9000 : 6500,
            system: deep
              ? `你在为一份高认知日报写「项目与原理」栏目，今天是 ${today()}。\n${lens}\n读者要的不是新闻，而是弄懂这个东西：它是什么、为什么现在出现、怎么做到的、背后成立的道理、和旧方案的差别、怎样借它的势。像一位懂技术也懂商业的朋友那样讲，具体到机制和组件。只根据给出的原文写；原文没有的内容不要编，也不要在正文里逐项声明原文缺了什么（不写「原文没有披露」「原文没有说明」这类句子）。某部分没有依据就少写，「问题」「差别」「商业」没有依据可以留空。原文可能只截取了开头，不能据此断言原文没有某项内容。用自己的话，不长段照抄。`
              : `你在为一份高认知日报写「新闻」栏目，今天是 ${today()}。\n${lens}\n只根据给出的原文写；原文缺失时只能用标题和已有摘要，细节写得少一些，绝不编造数字和名字。用自己的话概括，不长段照抄原文。`,
            prompt: batch.map((i) => `【条目 ${i}】${items[i].headline}\n来源：${items[i].sourceLabel} ${items[i].url}\n已有摘要：${items[i].what}\n原文${texts.get(i) ? `：\n${texts.get(i)}` : '：未能读取'}`).join('\n\n') });
          for (const e of ((r.json ?? {}) as { items?: any[] }).items ?? []) {
            const i = Number(e.i);
            if (!batch.includes(i)) continue;
            if (received.has(i)) { duplicates.add(i); continue; }
            received.add(i);
            items[i] = deep
              ? { ...items[i], whatItIs: e.whatItIs, problem: e.problem, howItWorks: e.howItWorks, principles: (e.principles ?? []).slice(0, 6), business: e.business, difference: e.difference, learnFirst: (e.learnFirst ?? []).slice(0, 5), sunTake: e.sunTake, summary: e.whatItIs, grounded: (texts.get(i) ?? '').trim().length >= 800 }
              : { ...items[i], summary: e.summary, details: (e.details ?? []).slice(0, 6), background: e.background, impact: (e.impact ?? []).slice(0, 4), counterpoint: e.counterpoint, grounded: (texts.get(i) ?? '').trim().length >= 800 };
          }
          for (const i of batch) items[i] = received.has(i) && !duplicates.has(i)
            ? { ...items[i], enrichState: 'done', enrichError: undefined, enrichErrorCategory: undefined }
            : { ...items[i], enrichState: 'failed', enrichErrorCategory: 'invalid_output', enrichError: duplicates.has(i) ? '模型重复返回条目' : '模型未返回条目' };
        } catch (error) {
          const category = classifyEnrichError(error) ?? 'other';
          for (const i of batch) items[i] = { ...items[i], enrichState: 'failed', enrichErrorCategory: category, enrichError: enrichErrorLabel[category] };
        }
        await setRow(db, id, { items });
      }
    };
    const settled = await Promise.allSettled([worker(), worker(), worker()]);
    const rejected = settled.find((result) => result.status === 'rejected');
    if (rejected?.status === 'rejected') {
      // Finish sibling writes before releasing this issue for a retry, retaining completed batches.
      await setRow(db, id, { items }).catch(() => {});
      throw rejected.reason;
    }
    if (unreadable.size) await setRow(db, id, { items });
}

/**
 * At most `limit` candidates in their original order. When there are too many, the sources with the most items give
 * some up first, so the sources listed last (research, Chinese media) are not the ones always cut.
 */
export function capPool<T extends { source: string }>(candidates: T[], limit: number): T[] {
  if (candidates.length <= limit) return candidates;
  const count = new Map<string, number>();
  for (const c of candidates) count.set(c.source, (count.get(c.source) ?? 0) + 1);
  let total = candidates.length;
  while (total > limit) {
    const [largest] = [...count].sort((a, b) => b[1] - a[1])[0];
    count.set(largest, count.get(largest)! - 1);
    total--;
  }
  const kept = new Map<string, number>();
  return candidates.filter((c) => { const n = kept.get(c.source) ?? 0; if (n >= count.get(c.source)!) return false; kept.set(c.source, n + 1); return true; });
}

/** Investor posts that announce a new investment (E43: 31 matches, no false ones on the Sequoia and a16z feeds). */
export const investmentAnnouncement = /^(Partnering with|Investing in|Our investment in|Announcing our investment|Why we invested)\b/i;

export async function buildBrief(db: Db, ai: AiService, id: string, opts: BriefOptions = {}) {
  const { candidates, stats } = await collect({ fetcher: opts.fetcher });
  await setRow(db, id, { stage: 'select', stats: { sources: stats, candidates: candidates.length } });
  if (!candidates.length) throw new Error('所有信息源都没有取到内容，检查网络后再试');
  const pool = capPool(candidates, 160);
  const reader = (await personalProfileAbout(db)).trim();
  const listing = pool.map((c, i) => `[c${i}] （${categoryLabel[c.category]} · ${c.sourceLabel}${c.date ? ` · ${c.date}` : ''}）${c.title}${c.excerpt ? `：${c.excerpt.slice(0, 220)}` : ''}`).join('\n');
  // Two selections in parallel so neither column crowds out the other: news from every source, deep items only from
  // sources that describe something buildable or learnable (code, papers, lab research, Show HN, startup posts).
  const deepPool = new Set(pool.map((c, i) => (['code', 'papers', 'labs', 'analysis'].includes(c.category) || /^Show HN|^Launch HN/i.test(c.title) || ['yc', 'a16z', 'sequoia'].includes(c.source) ? `c${i}` : '')).filter(Boolean));
  const deepListing = pool.map((c, i) => (deepPool.has(`c${i}`) ? `[c${i}] （${categoryLabel[c.category]} · ${c.sourceLabel}${c.date ? ` · ${c.date}` : ''}）${investmentAnnouncement.test(c.title) ? '【新投资公告】' : ''}${c.title}${c.excerpt ? `：${c.excerpt.slice(0, 220)}` : ''}` : '')).filter(Boolean).join('\n');
  const pick = (kind: 'news' | 'deep') => ai.generate({ feature: 'brief', model: opts.model, schema: pickSchema, maxTokens: 6000,
    system: `你是一份高认知日报的主编，今天是 ${today()}。\n${lens}${reader ? `\n读者自述：${reader.slice(0, 300)}\n写「行动」时可以参考读者在做的事，但只有信息和它确实相关时才联系，不相关就写一个人学习或验证这条信息的动作，不要硬扯。` : ''}`,
    prompt: kind === 'news'
      ? `下面是今天从 AI 实验室、风投、论文、开源、技术社区、深度分析和机构研报收集到的候选，带编号：\n${listing}\n\n只挑「新闻」：这个时代正在发生的关键事件（发布、融资、政策、并购、安全事件、宏观数据），6-8 条，kind 一律填 news，按重要性排序。`
      : `下面是今天的候选里描述具体项目、技术、论文和研究的部分，带编号：\n${deepListing}\n\n只挑「项目与原理」：真正值得弄懂的新项目、新技术、论文和研究报告，14-16 条（有些页面读不到原文会被去掉，所以多挑），kind 一律填 deep，按价值排序。这一栏要和新闻栏一样充实。来源尽量分散：GitHub Trending 和新项目、Show HN、红杉 / YC / a16z 投的或介绍的新公司（标了【新投资公告】的条目优先入选，它们比机构的观点文章更值得讲）、AI 实验室的技术报告、真正有影响力的论文（有代码、有基准、被业界采用或明显改变做法的；只为发顶会讲故事的增量工作不选）。同一来源最多 5 条。选的时候问自己：读者弄懂它的原理之后，认知会不会升级？纯新闻、纯观点、只有一句话标题的不选。theme 可以留空。` });
  const [newsRes, deepRes] = await Promise.all([pick('news'), pick('deep').catch(() => pick('deep')).catch(() => null)]);
  opts = { ...opts, model: newsRes.model };
  type Pick = { ref: string; kind?: string; keyword: string; headline: string; what: string; why: string; action: string; level: '必看' | '值得看' };
  const newsOut = (newsRes.json ?? {}) as { theme?: string; items?: Pick[] };
  const deepOut = ((deepRes?.json ?? {}) as { items?: Pick[] });
  const byRef = new Map(pool.map((c, i) => [`c${i}`, c]));
  // Refs are model-provided identity keys. Canonicalize only this key: source text and links
  // remain exactly as collected, while malformed/unusable keys cannot resolve to candidates.
  const canonicalRef = (value: unknown) => {
    const ref = String(value ?? '').trim();
    return /^c(?:0|[1-9]\d*)$/.test(ref) && byRef.has(ref) ? ref : null;
  };
  const selectedRefs = new Set<string>();
  const takeUnique = (values: Pick[], limit: number, kind: 'news' | 'deep') => {
    const selected: (Pick & { kind: 'news' | 'deep' })[] = [];
    for (const value of values) {
      const ref = canonicalRef(value.ref);
      if (!ref || selectedRefs.has(ref) || (kind === 'deep' && !deepPool.has(ref))) continue;
      selectedRefs.add(ref);
      selected.push({ ...value, kind });
      if (selected.length === limit) break;
    }
    return selected;
  };
  const out = { theme: newsOut.theme, items: [...takeUnique(newsOut.items ?? [], 8, 'news'), ...takeUnique(deepOut.items ?? [], 16, 'deep')] };
  const used = new Set<string>();
  const items: BriefItem[] = [];
  for (const it of out.items ?? []) {
    const ref = canonicalRef(it.ref);
    if (!ref) continue;
    const c: Candidate | undefined = byRef.get(ref);
    if (!c || used.has(ref)) continue;
    used.add(ref);
    items.push({ kind: (it as any).kind === 'deep' ? 'deep' : 'news', keyword: shortKeyword(it.keyword), category: c.category, headline: it.headline, what: it.what, why: it.why, action: it.action, level: it.level === '必看' ? '必看' : '值得看', title: c.title, url: c.url, source: c.source, sourceLabel: c.sourceLabel, date: c.date });
  }
  await setRow(db, id, { stage: 'enrich', theme: out.theme ?? '', items });
  // Enrich: read each article and write the longer fields from it, four items per call, three calls at a time. Each
  // finished batch is saved at once, so the page shows the long version of an item as soon as it exists.
  const enrich = (indices: number[]) => enrichBriefItems(db, ai, id, items, indices, opts);
  await enrich(items.map((_, i) => i));
  const selected = items.length;
  if (opts.web !== false) await setRow(db, id, { stage: 'web' });

  if (opts.web !== false) {
    try {
      const webAnchor = today();
      const webSystem = `你是一份高认知日报的记者，今天是 ${webAnchor}。\n${lens}\n必须联网搜索，只收录有原文链接、发生在最近 14 天内的事。来源只用一手来源（公司、实验室、机构、项目官网与代码仓库）或有采编标准的媒体（TechCrunch、Bloomberg、Reuters、FT、WSJ、The Information、晚点、36氪、财新等），不用转载站和聚合站。`;
      const have = items.map((i) => i.title).join('\n');
      // News and projects are searched separately, so the projects column gets its own share of the search.
      const [wn, wd] = await Promise.all([
        ai.generate({ feature: 'brief', model: opts.model, schema: webSchema, maxTokens: 6000, web: { maxTurns: 12 }, system: webSystem,
          prompt: `补充这些订阅源覆盖不到的新闻，最多 5 条，kind 一律填 news：超过 5000 万美元或估值显著跳升的融资；顶尖机构（如高盛、摩根士丹利、麦肯锡全球研究院、IMF、斯坦福 HAI、Epoch AI）的重要研报；影响行业的发布和政策。已经收录的不要重复：\n${have}` }).catch(() => null),
        ai.generate({ feature: 'brief', model: opts.model, schema: webSchema, maxTokens: 6000, web: { maxTurns: 14 }, system: webSystem,
          prompt: `补充「项目与原理」栏目，最多 6 条，kind 一律填 deep：最近的路演日（YC Demo Day 等）、创业大会、技术大会和融资大会上最值得关注的项目；红杉、YC、a16z 最近投资或重点介绍的新公司和它们在做的东西；GitHub Trending 和 Hacker News 上高质量的新项目；被业界采用、有代码或基准的有影响力的论文（只为发顶会的增量工作不要）。链接优先给项目自己的介绍页、代码仓库、论文页或投资机构的介绍文章。已经收录的不要重复：\n${have}` }).catch(() => null),
      ]);
      if (!wn && !wd) throw new Error('联网补充失败');
      const w = { json: { items: [...((wn?.json ?? {}) as { items?: any[] }).items?.slice(0, 5).map((e) => ({ ...e, kind: 'news' })) ?? [], ...((wd?.json ?? {}) as { items?: any[] }).items?.slice(0, 6).map((e) => ({ ...e, kind: 'deep' })) ?? []] } };
      const extra = ((w.json ?? {}) as { items?: any[] }).items ?? [];
      const seen = new Set(items.map((i) => canonicalBriefUrl(i.url)));
      for (const e of extra.slice(0, 11)) {
        const url = String(e.url ?? '');
        const fresh = typeof e.date === 'string' && isCalendarDate(e.date) && e.date >= addDays(webAnchor, -14) && e.date <= webAnchor;
        if (!trustedUrl(url) || !fresh || seen.has(canonicalBriefUrl(url))) continue;
        seen.add(canonicalBriefUrl(url));
        items.push({ kind: e.kind === 'deep' ? 'deep' : 'news', keyword: shortKeyword(e.keyword), category: categories.includes(e.category) ? e.category : 'capital', headline: e.headline, what: e.what, why: e.why, action: e.action, level: '值得看', title: e.title, url, source: 'web', sourceLabel: e.source || '联网搜索', date: /^\d{4}-\d{2}-\d{2}$/.test(e.date ?? '') ? e.date : null, fromWeb: true });
      }
    } catch (error) {
      const row = (await db.query('SELECT stats FROM daily_briefs WHERE id=$1', [id])).rows[0];
      await setRow(db, id, { stats: { ...(row?.stats ?? {}), webError: (error as Error).message } });
    }
  }
  if (items.length > selected) { await setRow(db, id, { stage: 'enrich', items }); await enrich(items.map((_, i) => i).slice(selected)); }
  // Synthesize: the main thread is rewritten from the finished write-ups, not from the headlines.
  const kept = items.filter((it) => !it.dropped);
  items.length = 0;
  items.push(...kept);
  await setRow(db, id, { stage: 'synthesize', items });
  let theme = out.theme ?? '';
  try {
    const digest = items.map((it, i) => `${i + 1}. [${it.kind === 'deep' ? '项目与原理' : '新闻'}] ${it.headline}：${(it.kind === 'deep' ? `${it.problem ?? ''} ${it.howItWorks ?? ''}` : it.summary ?? it.what).slice(0, 400)}\n   孙学：${(it.sunTake ?? it.why).slice(0, 240)}`).join('\n');
    // The reader's active maps, so the brief can say which news touches their own plans.
    const maps = await db.query<{ id: string; title: string; kind: string; description: string }>("SELECT id, title, kind, description FROM maps WHERE NOT archived AND kind <> 'invest' ORDER BY updated_at DESC LIMIT 12");
    const mapList = maps.rows.map((m) => `- 「${m.title}」${m.description ? `：${m.description.slice(0, 60)}` : ''}`).join('\n');
    const r = await ai.generate({ feature: 'brief', model: opts.model, schema: synthSchema, maxTokens: 6000,
      system: `你是这份日报的主编，今天是 ${today()}。\n${lens}\n用孙学的方法把今天的信息串成一条主线：先看时代在往哪里走，再看增量和信息差在哪里，最后落到读者这周能做的事。不说空话，每个判断都点名对应的条目。${mapList ? '\n读者正在做的事（他的地图）列在最后。哪条新闻和其中某张地图真的有关，就在 forYou 里写出对他的计划意味着什么；没有关联就留空。' : ''}`,
      prompt: `${digest}${mapList ? `\n\n读者的地图：\n${mapList}` : ''}` });
    const synth = (r.json ?? {}) as { theme?: string; forYou?: { item?: unknown; map?: unknown; meaning?: unknown }[] };
    theme = synth.theme || theme;
    const byTitle = new Map(maps.rows.map((m) => [m.title, m.id]));
    for (const link of Array.isArray(synth.forYou) ? synth.forYou.slice(0, 4) : []) {
      const index = Number(link.item) - 1;
      const mapId = byTitle.get(String(link.map ?? '').replace(/^「|」$/g, ''));
      // Only links to a real item and a real map are kept; a guessed title or number is dropped.
      if (!Number.isInteger(index) || !items[index] || !mapId || typeof link.meaning !== 'string' || !link.meaning.trim()) continue;
      items[index].forYou = { mapId, mapTitle: String(link.map).replace(/^「|」$/g, ''), meaning: link.meaning.trim().slice(0, 300) };
    }
  } catch { /* the selection's shorter theme stays */ }
  // Which items are evidence for or against a judgment on record (belief-evidence.ts). A failure here leaves the
  // brief without the card and records why; it never fails the issue.
  let beliefEvidenceResult: Awaited<ReturnType<typeof beliefEvidence>> = null;
  let beliefEvidenceError: string | undefined;
  try { beliefEvidenceResult = await beliefEvidence(ai, { beliefs: await openBeliefs(db), items, model: opts.model }); }
  catch (error) { beliefEvidenceError = error instanceof Error ? error.message.slice(0, 200) : String(error); }
  const saved = await db.query<{ stats: Record<string, unknown> }>('SELECT stats FROM daily_briefs WHERE id=$1', [id]);
  const enrichmentFailures = items.filter((item) => item.enrichState === 'failed').length;
  await setRow(db, id, { status: 'done', stage: 'done', theme, items, stats: { ...saved.rows[0]?.stats, enrichmentFailures, partial: enrichmentFailures > 0, model: opts.model ?? null, ...(beliefEvidenceResult ? { beliefEvidence: beliefEvidenceResult } : {}), ...(beliefEvidenceError ? { beliefEvidenceError } : {}) }, finished_at: new Date().toISOString() });
}
