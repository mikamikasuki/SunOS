'use client';
import { ArrowRight, Atom, Compass, ThumbsUp, Crosshair, ExternalLink, ListPlus, MessageSquare, Newspaper, RefreshCw, Scale, Sparkles, Target } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { createContext, useContext, useEffect, useState } from 'react';
import { Empty, Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { briefLabel } from '@/components/shell/shell';

export interface BriefItem {
  /** Marked 有用 by the person; counts as the day's 「新信息」 in 孙学每日修炼. */
  useful?: { at: string; note: string };
  keyword: string; category: string; headline: string; what: string; why: string; action: string; level: '必看' | '值得看';
  title: string; url: string; source: string; sourceLabel: string; date: string | null; fromWeb?: boolean;
  summary?: string; details?: string[]; background?: string; impact?: { who: string; how: string }[]; counterpoint?: string; grounded?: boolean;
  kind?: 'news' | 'deep';
  dropped?: boolean;
  enrichState?: 'running' | 'done' | 'failed'; enrichError?: string;
  enrichErrorCategory?: 'source_unreadable' | 'rate_limited' | 'schema' | 'provider' | 'invalid_output' | 'other';
  whatItIs?: string; problem?: string; howItWorks?: string; principles?: string[]; business?: string; difference?: string; learnFirst?: string[]; sunTake?: string;
  /** What this item means for one of the reader's maps (set when the brief is written). */
  forYou?: { mapId: string; mapTitle: string; meaning: string };
}
export interface BeliefEvidence { beliefId: string; statement: string; prior: number | null; posterior: number | null; links: { item: number; headline: string; url: string; direction: 'supports' | 'contradicts'; quote: string; why: string; ratio: number; condition: string | null }[] }
export interface Brief { id: string; day: string; status: 'running' | 'done' | 'failed'; stage: string; theme: string; items: BriefItem[]; stats: { beliefEvidence?: { checked: number; items: number; evidence: BeliefEvidence[] }; sources?: { id: string; label: string; category: string; count: number; error: string | null }[]; candidates?: number; webError?: string; enrichmentFailures?: number; partial?: boolean }; error: string | null; createdAt: string; finishedAt: string | null }

export const categoryLabel: Record<string, string> = { labs: 'AI 实验室', capital: '资本与创业', papers: '论文', code: '开源项目', community: '技术社区', analysis: '深度分析', research: '机构研报', china: '中文前沿' };
const enrichErrorCategoryLabel: Record<NonNullable<BriefItem['enrichErrorCategory']>, string> = {
  source_unreadable: '原文未读', rate_limited: '请求受限', schema: '格式错误', provider: '服务异常', invalid_output: '返回内容无效', other: '其他原因',
};
const stageText: Record<string, string> = { collect: '正在读取信息源…', select: '正在用孙学的眼光挑选…', web: '正在联网补充路演日、大会和研报…', enrich: '正在逐篇读原文，写新闻和项目原理…', synthesize: '正在用孙学串起今天的主线…' };

function useBrief() {
  const res = useApi<{ latest: Brief | null; done: Brief | null }>('/brief/latest');
  const running = res.data?.latest?.status === 'running';
  const { mutate } = res;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void mutate(), 4000);
    return () => clearInterval(t);
  }, [running, mutate]);
  return res;
}

function useGenerate() {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { await api('/brief/generate', { body: {} }); await invalidate('/brief'); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return { run, busy };
}

/**
 * Two rows of keyword blocks drifting slowly left, the second row offset by half a block and a little slower so the
 * rows never line up. Each row is rendered twice back to back and moved by exactly one copy's width, which makes the
 * loop seamless. Hover or focus pauses it; with reduced motion the rows stay still and scroll by hand.
 */
function BriefMarquee({ items }: { items: BriefItem[] }) {
  const rows = [items.filter((_, i) => i % 2 === 0), items.filter((_, i) => i % 2 === 1)];
  return (
    <div className="brief-marquee" aria-label="今天的关键词">
      {rows.map((row, r) => row.length > 0 && (
        <div key={r} className={`brief-row${r ? ' offset' : ''}`} style={{ ['--dur' as string]: `${Math.max(24, row.length * 7 + r * 6)}s` }}>
          <div className="brief-track">
            {[0, 1].map((copy) => row.map((it, i) => (
              <span key={`${copy}-${i}`} aria-hidden={copy === 1 || undefined} className={`brief-chip cat-${it.category}${it.level === '必看' ? ' must' : ''}`} title={it.headline}>{it.keyword}</span>
            )))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The entry on 今天: keyword blocks only; the whole card opens the brief. */
export function BriefCard() {
  const { data } = useBrief();
  const { run, busy } = useGenerate();
  const router = useRouter();
  const brief = data?.done;
  const running = data?.latest?.status === 'running';
  const enrichmentFailures = brief?.stats.enrichmentFailures ?? brief?.items.filter((item) => item.enrichState === 'failed').length ?? 0;
  const open = () => router.push('/maps/brief');
  return (
    <section className="card brief-card" role="link" tabIndex={0} aria-label="打开孙学日报" onClick={open} onKeyDown={(e) => { if (e.key === 'Enter') open(); }}>
      <div className="card-header">
        <h3><Target />孙学日报{brief && <span className="tiny faint" style={{ fontWeight: 400 }}>{brief.day} · {brief.items.length} 条{(brief.stats.partial || enrichmentFailures > 0) && ` · 部分完成 · ${enrichmentFailures} 条扩写失败`}</span>}</h3>
        <span className="row gap-6" onClick={(e) => e.stopPropagation()}>
          {running ? <span className="tiny muted row gap-6"><Spinner />{stageText[data!.latest!.stage] ?? '生成中…'}</span>
            : <button className="btn btn-ghost btn-sm" onClick={run} disabled={busy}>{busy ? <Spinner /> : <RefreshCw />}{brief ? '更新' : '生成'}</button>}
          <Link href="/maps/brief" className="btn btn-ghost btn-sm">打开<ArrowRight /></Link>
        </span>
      </div>
      {brief?.items.length ? <BriefMarquee items={brief.items} /> : (
        <div className="brief-strip"><span className="small muted" style={{ padding: '0 4px' }}>{running ? '第一份日报正在生成，大约 2 分钟。' : '从 AI 实验室、红杉、a16z、YC、论文、GitHub、Hacker News 和顶尖研报里，挑出今天最值得知道的事。'}</span></div>
      )}
    </section>
  );
}

function ItemCard({ it, pending }: { it: BriefItem; pending?: boolean }) {
  const ui = useUi();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const toTask = async () => {
    try { await api('/tasks', { body: { title: it.action.length > 200 ? `${it.action.slice(0, 199)}…` : it.action, notes: `行动：${it.action}\n来自孙学日报：${it.headline}\n${it.url}` } }); await invalidate('/tasks', '/dashboard'); ui.toast('已加入待办', 'success'); } catch (e) { ui.error(e); }
  };
  const explore = async () => {
    setBusy(true);
    try {
      const r = await api<{ map: { id: string } }>('/maps/generate', { body: { kind: 'knowledge', prompt: `深入了解：${it.headline}（${it.title}，${it.url}）。它是什么、为什么重要、对普通人有什么机会`, web: true, depth: 'deep' } });
      await invalidate('/maps');
      router.push(`/maps/${r.map.id}`);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <article className="card brief-item">
      <div className="row gap-8 wrap">
        <span className={`brief-chip cat-${it.category}${it.level === '必看' ? ' must' : ''}`}>{it.keyword}</span>
        {it.level === '必看' && <span className="badge badge-red">必看</span>}
        <span className="tiny faint">{categoryLabel[it.category] ?? it.category} · {it.sourceLabel}{it.date ? ` · ${it.date}` : ''}{it.fromWeb ? ' · 联网补充' : ''}</span>
      </div>
      <h3 className="brief-headline">{it.headline}</h3>
      <a className="tiny faint row gap-2" href={it.url} target="_blank" rel="noreferrer noopener">{it.title}<ExternalLink size={11} /></a>
      <p className="small brief-summary">{it.summary ?? it.what}</p>
      {it.details && it.details.length > 0 && (
        <div className="brief-block"><div className="label">关键细节</div><ul className="tight">{it.details.map((d, i) => <li key={i} className="small">{d}</li>)}</ul></div>
      )}
      {it.background && <div className="brief-block"><div className="label">背景</div><p className="small">{it.background}</p></div>}
      <div className="brief-why small"><b>孙学洞察：</b>{it.why}</div>
      {it.impact && it.impact.length > 0 && (
        <div className="brief-block"><div className="label">对谁有影响</div><div className="brief-impact">{it.impact.map((x, i) => <div key={i} className="small"><span className="badge">{x.who}</span> {x.how}</div>)}</div></div>
      )}
      {it.counterpoint && <div className="brief-block"><div className="label">反方与不确定</div><p className="small muted">{it.counterpoint}</p></div>}
      <div className="small brief-action"><b>今天能做：</b>{it.action}</div>
      {it.grounded === false && <div className="tiny faint">原文没有读取到，这一条的内容基于标题和摘要。</div>}
      {it.enrichState === 'failed' && <div className="tiny muted">{it.enrichErrorCategory === 'source_unreadable' ? '原文未读' : '扩写失败'}{it.enrichErrorCategory && ` · ${enrichErrorCategoryLabel[it.enrichErrorCategory]}`}{it.enrichError ? `：${it.enrichError}` : '，保留原摘要'}</div>}
      {pending && !it.summary && <div className="tiny muted row gap-6"><Spinner />正在读原文，摘要、细节和影响马上补上</div>}
      <div className="grow" />
      <div className="row gap-6 wrap" style={{ marginTop: 4 }}>
        <button className="btn btn-sm" onClick={toTask}><ListPlus />加入待办</button>
        <button className="btn btn-sm" onClick={explore} disabled={busy}>{busy ? <Spinner /> : <Compass />}深入探索</button>
        <UsefulButton it={it} />
        <Link className="btn btn-sm btn-ghost" href={`/chat?q=${encodeURIComponent(`关于「${it.headline}」（${it.url}）：用孙学的思路，这件事对我意味着什么，我能抓住什么机会？`)}`}><MessageSquare />问 AI</Link>
        <Link className="btn btn-sm btn-ghost" href={`/chat?q=${encodeURIComponent(`/第一性原理 「${it.headline}」这件事：它背后的基本面是什么，常见解读哪里站不住，对普通人真正的机会和风险在哪里？已知：${(it.summary ?? it.what).slice(0, 300)}`)}`}><Atom />第一性原理拆解</Link>
      </div>
    </article>
  );
}

/** 项目与原理: what it is, why now, how it works, the logic underneath, and how to ride it. */
function DeepCard({ it, pending }: { it: BriefItem; pending?: boolean }) {
  const ui = useUi();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const toTask = async () => {
    try { await api('/tasks', { body: { title: `弄懂：${it.keyword}`, notes: `来自孙学日报：${it.headline}\n先学：${(it.learnFirst ?? []).join('、')}\n${it.url}` } }); await invalidate('/tasks', '/dashboard'); ui.toast('已加入待办', 'success'); } catch (e) { ui.error(e); }
  };
  const explore = async () => {
    setBusy(true);
    try {
      const r = await api<{ map: { id: string } }>('/maps/generate', { body: { kind: 'knowledge', prompt: `系统弄懂：${it.headline}（${it.url}）。它的核心原理、需要的前置知识（${(it.learnFirst ?? []).join('、')}）、同类方案对比和动手实践`, web: true, depth: 'deep', intent: 'learn' } });
      await invalidate('/maps');
      router.push(`/maps/${r.map.id}`);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <article className="card brief-item deep">
      <div className="row gap-8 wrap">
        <span className={`brief-chip cat-${it.category}${it.level === '必看' ? ' must' : ''}`}>{it.keyword}</span>
        {it.level === '必看' && <span className="badge badge-red">必看</span>}
        <span className="tiny faint">{categoryLabel[it.category] ?? it.category} · {it.sourceLabel}{it.date ? ` · ${it.date}` : ''}</span>
      </div>
      <h3 className="brief-headline">{it.headline}</h3>
      <a className="tiny faint row gap-2" href={it.url} target="_blank" rel="noreferrer noopener">{it.title}<ExternalLink size={11} /></a>
      {it.whatItIs ? <p className="brief-summary strong">{it.whatItIs}</p> : <p className="small brief-summary">{it.what}</p>}
      {it.problem && <div className="brief-block"><div className="label">解决什么问题，为什么是现在</div><p className="small">{it.problem}</p></div>}
      {it.howItWorks && <div className="brief-block how"><div className="label">怎么做到的</div><p className="small">{it.howItWorks}</p></div>}
      {it.principles && it.principles.length > 0 && <div className="brief-block"><div className="label">底层逻辑</div><ul className="tight">{it.principles.map((d, i) => <li key={i} className="small">{d}</li>)}</ul></div>}
      {it.difference && <div className="brief-block"><div className="label">和已有方案的区别</div><p className="small">{it.difference}</p></div>}
      {it.business && <div className="brief-block"><div className="label">谁会用、怎么长大</div><p className="small">{it.business}</p></div>}
      <div className="brief-why small"><b>孙学视角：</b>{it.sunTake ?? it.why}</div>
      {it.learnFirst && it.learnFirst.length > 0 && <div className="small row wrap gap-6"><b>想弄懂先学：</b>{it.learnFirst.map((x) => <span key={x} className="badge">{x}</span>)}</div>}
      <div className="small brief-action"><b>今天能做：</b>{it.action}</div>
      {it.grounded === false && <div className="tiny faint">原文没有读取到，这一条的内容基于标题和摘要。</div>}
      {it.enrichState === 'failed' && <div className="tiny muted">{it.enrichErrorCategory === 'source_unreadable' ? '原文未读' : '扩写失败'}{it.enrichErrorCategory && ` · ${enrichErrorCategoryLabel[it.enrichErrorCategory]}`}{it.enrichError ? `：${it.enrichError}` : '，保留原摘要'}</div>}
      {pending && !it.howItWorks && <div className="tiny muted row gap-6"><Spinner />正在读项目原文，原理和底层逻辑马上补上</div>}
      <div className="grow" />
      <div className="row gap-6 wrap" style={{ marginTop: 4 }}>
        <button className="btn btn-sm" onClick={explore} disabled={busy}>{busy ? <Spinner /> : <Compass />}生成学习地图</button>
        <button className="btn btn-sm" onClick={toTask}><ListPlus />加入待办</button>
        <UsefulButton it={it} />
        <Link className="btn btn-sm btn-ghost" href={`/chat?q=${encodeURIComponent(`用孙学帮我拆解「${it.headline}」（${it.url}）：它的原理是什么，我怎样借它的势？`)}`}><MessageSquare />问 AI</Link>
        <Link className="btn btn-sm btn-ghost" href={`/chat?q=${encodeURIComponent(`/第一性原理 「${it.headline}」这个项目：它解决的问题在基本面上是否成立，它的做法在成本和供需上为什么现在可行，换我来做该从哪一步开始？已知：${(it.whatItIs ?? it.what ?? '').slice(0, 300)}`)}`}><Atom />第一性原理拆解</Link>
      </div>
    </article>
  );
}

/** The full brief in 探图: today's thread first, then every item, filterable by category. */
export function BriefView() {
  const ui = useUi();
  const [retrying, setRetrying] = useState(false);
  const { data, isLoading } = useBrief();
  const { run: generate, busy } = useGenerate();
  const router = useRouter();
  const [cat, setCat] = useState<string>('all');
  // On a phone the two columns stack, so a switch keeps 项目与原理 one tap away instead of below every news item.
  const [column, setColumn] = useState<'news' | 'deep'>('news');
  // ?id= opens a past issue; without it the page follows the newest one.
  const pickedId = useSearchParams().get('id');
  const { data: picked, error: pickedError, mutate: retryPicked } = useApi<Brief>(pickedId ? `/brief/${pickedId}` : null, { keepPreviousData: false, refreshInterval: (value) => value?.status === 'running' ? 1500 : 0 });
  const { data: history } = useApi<{ items: { id: string; day: string; createdAt: string; count: number; keywords: string[] }[] }>('/brief/history?limit=60');
  const latest = data?.latest;
  const running = latest?.status === 'running';
  // While a new issue is being written, show it as soon as it has items; each card fills in as its article is read.
  const brief = pickedId ? picked : running && latest!.items.length ? latest : data?.done;
  const partial = !pickedId && brief === latest && running;
  const run = async () => { if (pickedId) router.push('/maps/brief'); await generate(); };
  const cats = brief ? [...new Set(brief.items.map((i) => i.category))] : [];
  const effectiveCat = cat === 'all' || cats.includes(cat) ? cat : 'all';
  const items = brief?.items.filter((i) => !i.dropped && (effectiveCat === 'all' || i.category === effectiveCat)) ?? [];
  useEffect(() => {
    if (brief && cat !== 'all' && !brief.items.some((item) => item.category === cat)) setCat('all');
  }, [brief?.id, brief?.items, cat]);
  const sources = brief?.stats.sources ?? [];
  const { data: catalog } = useApi<{ sources: unknown[] }>('/brief/sources');
  return (
    <BriefRef.Provider value={brief ? { id: brief.id, items: brief.items } : null}>
    <div className="page">
      <div className="page-inner brief-page">
        <div className="page-header">
          <div><h1>孙学日报</h1><p>升级大脑的输入：只从高质量信息源里挑，按时代增量、信息差和价值断点筛选。</p></div>
          <button className="btn" onClick={run} disabled={busy || running}>{busy || running ? <Spinner /> : <RefreshCw />}{running ? '生成中' : '生成新的一期'}</button>
        </div>
        {running && <div className="gen-banner"><Spinner /><div className="grow small strong">{stageText[latest!.stage] ?? '生成中…'}{partial ? `已写好 ${latest!.items.filter((i) => i.summary).length}/${latest!.items.length} 条，可以先读` : ''}</div></div>}
        {latest?.status === 'failed' && <div className="gen-banner failed"><div className="grow small">上一次生成失败：{latest.error}</div></div>}
        {brief?.status === 'running' && brief.id !== latest?.id && <div className="gen-banner"><Spinner /><div className="grow small">正在补全这一期的未完成条目，已有内容可以继续阅读。</div></div>}
        {brief && brief.status !== 'running' && brief.items.some((item) => item.enrichState === 'failed' || item.enrichState === 'running') && <div className="gen-banner failed">
          <div className="grow small">部分完成：{brief.items.filter((item) => item.enrichState === 'failed' || item.enrichState === 'running').length} 条扩写未完成，已有内容已保留。</div>
          <button className="btn btn-sm" disabled={retrying} onClick={async () => {
            setRetrying(true);
            try { await api(`/brief/${brief.id}/retry`, { body: {} }); await invalidate('/brief'); }
            catch (error) { ui.error(error); }
            finally { setRetrying(false); }
          }}>{retrying ? '正在重试…' : '只重试未完成条目'}</button>
        </div>}
        {pickedId && !picked && pickedError && <div role="alert" className="card card-pad">{pickedError.message || '历史日报加载失败'}<button className="btn btn-sm" onClick={() => void retryPicked()}>重试</button></div>}
        {((isLoading && !data) || (pickedId && !picked && !pickedError)) && <Spinner />}
        {data && !brief && !running && !pickedId && <Empty icon={<Newspaper />} title="还没有日报" action={<button className="btn btn-primary" onClick={run} disabled={busy}><Sparkles />生成第一期</button>}>会读取 {catalog?.sources.length ?? '二十多'} 个信息源，再联网补充路演日、大会和研报，大约 2-3 分钟。</Empty>}
        {brief && (
          <>
            {history && history.items.length > 1 && (
              <div className="brief-history" role="navigation" aria-label="往期日报">
                <span className="tiny faint">往期</span>
                {history.items.map((h) => (
                  <Link key={h.id} href={`/maps/brief?id=${h.id}`} className="chip" aria-current={h.id === brief.id ? 'page' : undefined} aria-pressed={h.id === brief.id} title={h.keywords.join('、')}>
                    {briefLabel(h, history.items)} <span className="tiny faint">{h.count} 条</span>
                  </Link>
                ))}
              </div>
            )}
            {pickedId && <p className="small muted" style={{ marginBottom: 12 }}>这是 {brief.day} 的一期。<Link href="/maps/brief" style={{ color: 'var(--accent-text)' }}>回到最新一期</Link></p>}
            {brief.theme && <section className="card card-pad sun-card sun-top"><h3 className="sec-h"><Target size={16} />{brief.day} 的主线</h3><Markdown>{brief.theme}</Markdown></section>}
            {/* The news that bears on the reader's own maps (时代 × 处境): what it changes for that plan. */}
            {brief.items.some((i) => i.forYou && !i.dropped) && (
              <section className="card card-pad" style={{ marginBottom: 16 }}>
                <h3 className="sec-h"><Crosshair size={16} />和你正在做的事有关</h3>
                <div className="col gap-10">{brief.items.filter((i) => i.forYou && !i.dropped).map((i, n) => (
                  <div key={n} className="digest-item">
                    <div className="small strong">{i.headline}</div>
                    <div className="small" style={{ marginTop: 3 }}><Link href={`/maps/${i.forYou!.mapId}`} className="badge badge-blue">「{i.forYou!.mapTitle}」</Link> {i.forYou!.meaning}</div>
                  </div>
                ))}</div>
              </section>
            )}
            {/* Saying so when nothing in the issue tests any open judgment: the sources do not cover what the reader is betting on. */}
            {brief.stats.beliefEvidence && brief.stats.beliefEvidence.checked > 0 && brief.stats.beliefEvidence.evidence.length === 0 && (
              <p className="small muted" style={{ marginBottom: 16 }}><Scale size={14} /> 今天的 {brief.stats.beliefEvidence.items} 条信息里，没有一条能检验<Link href="/beliefs" style={{ color: 'var(--accent-text)' }}>判断簿</Link>里 {brief.stats.beliefEvidence.checked} 条还没有结论的判断。话题相关但证明不了对错的不算。</p>
            )}
            {/* Items that are evidence for or against a judgment on record; contradicting evidence first. */}
            {brief.stats.beliefEvidence && brief.stats.beliefEvidence.evidence.length > 0 && (
              <section className="card card-pad" style={{ marginBottom: 16 }}>
                <h3 className="sec-h"><Scale size={16} />检验你的判断</h3>
                <p className="tiny faint" style={{ marginBottom: 8 }}>对照了判断簿里 {brief.stats.beliefEvidence.checked} 条还没有结论的判断。只列能区分对错的信息，话题相关但证明不了什么的不列；反面证据排在前面。要不要改判由你决定。</p>
                <div className="col gap-10">{brief.stats.beliefEvidence.evidence.map((e) => (
                  <div key={e.beliefId} className="digest-item">
                    <div className="small strong"><Link href="/beliefs">「{e.statement}」</Link></div>
                    {e.prior != null && e.posterior != null && <div className="small" style={{ marginTop: 3 }}>当时给的可能性 {Math.round(e.prior * 100)}%，{Math.round(e.prior * 100) === Math.round(e.posterior * 100) ? '下面正反两边的证据大致相互抵消，暂时不用改' : <>如果采信下面的证据，约为 <strong>{Math.round(e.posterior * 100)}%</strong></>}</div>}
                    {e.links.map((l, n) => (
                      <div key={n} className="small" style={{ marginTop: 6 }}>
                        <span className={`badge ${l.direction === 'contradicts' ? 'badge-red' : 'badge-green'}`}>{l.direction === 'contradicts' ? '反面证据' : '支持'}</span>{' '}
                        {l.condition && <span className="badge badge-amber">触及改判条件</span>}{' '}
                        <a href={l.url} target="_blank" rel="noreferrer">{l.headline}</a>
                        <div className="muted" style={{ marginTop: 2 }}>原文：「{l.quote}」</div>
                        {l.why && <div className="muted">{l.why}</div>}
                        {l.condition && <div className="muted">你写下的改判条件：{l.condition}</div>}
                      </div>
                    ))}
                  </div>
                ))}</div>
              </section>
            )}
            <div className="row wrap gap-6" style={{ marginBottom: 12 }}>
              <button className="chip" aria-pressed={effectiveCat === 'all'} onClick={() => setCat('all')}>全部 {brief.items.length}</button>
              {cats.map((c) => <button key={c} className="chip" aria-pressed={effectiveCat === c} onClick={() => setCat(c)}>{categoryLabel[c] ?? c} {brief.items.filter((i) => i.category === c).length}</button>)}
            </div>
            {/* News on the left, projects and principles on the right; older issues without kinds are all news. */}
            <div className="seg brief-column-switch">
              <button aria-pressed={column === 'news'} onClick={() => setColumn('news')}><Newspaper />新闻 {items.filter((i) => i.kind !== 'deep').length}</button>
              <button aria-pressed={column === 'deep'} onClick={() => setColumn('deep')}><Sparkles />项目与原理 {items.filter((i) => i.kind === 'deep').length}</button>
            </div>
            <div className={`brief-columns show-${column}`}>
              <section className="brief-col brief-col-news">
                <h2 className="brief-col-title"><Newspaper size={16} />新闻 <span className="tiny faint">发生了什么</span></h2>
                {items.filter((i) => i.kind !== 'deep').map((it, i) => <ItemCard key={`${it.url}-${i}`} it={it} pending={partial} />)}
              </section>
              <section className="brief-col brief-col-deep">
                <h2 className="brief-col-title"><Sparkles size={16} />项目与原理 <span className="tiny faint">值得弄懂的东西</span></h2>
                {items.some((i) => i.kind === 'deep') ? items.filter((i) => i.kind === 'deep').map((it, i) => <DeepCard key={`${it.url}-${i}`} it={it} pending={partial} />)
                  : <p className="small muted">这一期生成于栏目拆分之前，没有项目与原理。生成新的一期就会有。</p>}
              </section>
            </div>
            <details className="brief-sources">
              <summary className="small muted">这一期读了 {sources.length} 个信息源、{brief.stats.candidates ?? 0} 条候选</summary>
              <div className="row wrap gap-6" style={{ marginTop: 8 }}>{sources.map((s) => <span key={s.id} className={`badge${s.error ? ' badge-outline' : ''}`} title={s.error ?? undefined}>{s.label} {s.error ? '未取到' : s.count}</span>)}</div>
              {brief.stats.webError && <p className="tiny faint" style={{ marginTop: 6 }}>联网补充没有完成：{brief.stats.webError}</p>}
            </details>
          </>
        )}
      </div>
    </div>
    </BriefRef.Provider>
  );
}

/** The brief on screen, so a card can find its item's index in the stored list (filters keep the same objects). */
const BriefRef = createContext<{ id: string; items: BriefItem[] } | null>(null);

/** 「有用」: marks the item as valuable new information; it counts toward the day's 孙学每日修炼. */
function UsefulButton({ it }: { it: BriefItem }) {
  const ref = useContext(BriefRef);
  const ui = useUi();
  const [on, setOn] = useState(Boolean(it.useful));
  const [busy, setBusy] = useState(false);
  const index = ref ? ref.items.indexOf(it) : -1;
  if (!ref || index < 0) return null;
  const toggle = async () => {
    setBusy(true);
    try {
      await api(`/brief/${ref.id}/items/${index}/useful`, { method: 'PUT', body: { useful: !on } });
      setOn(!on);
      await invalidate('/brief', '/training');
      if (!on) ui.toast('已标为有用，今天的「新信息」修炼自动勾上', 'success');
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return <button className={`btn btn-sm ${on ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={on} onClick={toggle} disabled={busy}><ThumbsUp />{on ? '已标为有用' : '有用'}</button>;
}
