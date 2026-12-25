'use client';
import { ClaimStatusBadge, StakeBadge } from '@/components/evidence';
import { TabList } from '@/components/tab-list';
import { AlertTriangle, Atom, CalendarCheck, ClipboardList, Compass, Flag, Gavel, ListOrdered, Route, Scale, SearchCheck, Signpost, Sparkles, Target } from 'lucide-react';
import { useState } from 'react';
import { Empty, Markdown, Progress, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { Generation, LifeEssentials, LifeMilestones, LifeOverview as Life, MapDetail, RealityReport } from '@/lib/types';
import { Essentials, OptionLawChips, OptionLawNotes, PayoffTable } from './needs';
import { StaleBanner } from './stale';
import { FirstPrinciplesSection, startMapFirstPrinciples } from '@/features/thinking/first-principles';
import { TwoPathsSection } from '@/features/thinking/two-paths';
import { LaborMindsetSection } from '@/features/thinking/labor-mindset';
import { RealityButton, RealityPanel } from './reality';

const stageText: Record<string, string> = {
  reality: '正在搜集真实用户反馈：知乎、小红书、脉脉、一亩三分地、Reddit、Blind 和招聘数据…',
  draft: '正在按调研结果拆解目标…',
  overview: '正在写概览和须知：现状、本质问题、每条路的收益结构、优先顺序和开始前要知道的事…',
  labor: '正在写反面教材：按力工思维会怎么选…',
};

function LifeBanner({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const g = detail.map.meta.generation as Generation | undefined;
  if (!g || (g.status === 'done' && !g.errors?.length)) return null;
  const resume = async () => {
    setBusy(true);
    try { await api(`/maps/${detail.map.id}/life/resume`, { body: {} }); onRefresh(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const pct = { reality: 15, draft: 55, overview: 85, labor: 95 }[g.stage as string] ?? 100;
  return (
    <div className={`gen-banner${g.status === 'failed' ? ' failed' : ''}`}>
      {g.status === 'running' ? <Spinner /> : <AlertTriangle size={16} />}
      <div className="grow">
        <div className="small strong">{g.status === 'running' ? stageText[g.stage] ?? '正在生成…' : g.status === 'failed' ? '生成没有完成' : '有一步没有完成'}</div>
        {g.status === 'running' && g.workerActive === false ? <div className="tiny muted">后台生成已退出，可以重新生成。</div> : g.status === 'running' && <div className="tiny muted">先调研再规划，已经完成的部分会先出现。联网调研较复杂时可能需要更久。</div>}
        {(g.errors?.length || g.error) && <div className="tiny" style={{ color: 'var(--red)' }}>{g.error ?? g.errors.join('；')}</div>}
        {g.status === 'running' && <div style={{ marginTop: 8 }}><Progress value={pct} /></div>}
      </div>
      {(g.status === 'failed' || (g.status === 'running' && g.workerActive === false)) && <button className="btn btn-sm" onClick={resume} disabled={busy}>{busy ? <Spinner /> : null}重新生成</button>}
    </div>
  );
}

/** Character pairs, for matching a path to the checked claims that talk about the same thing. */
const pairs = (s: string) => new Set([...s.replace(/[\s，。、；：「」（）,.;:()]/g, '')].map((c, i, a) => c + (a[i + 1] ?? '')).slice(0, -1));

/**
 * 「为什么这样判断」 under a path: the checked claims from this map's reality check that are closest to the path, with
 * their verdict and the corrected finding, so the odds and the 真实情况 line can be traced to evidence.
 */
function WhyPath({ text, reality, onOpenTab }: { text: string; reality: RealityReport | undefined; onOpenTab: () => void }) {
  const [open, setOpen] = useState(false);
  const claims = reality?.adjudication?.claims ?? [];
  const mine = pairs(text);
  const related = claims.map((c) => {
    const theirs = pairs(`${c.claim} ${c.finding ?? ''}`);
    let n = 0; for (const g of theirs) if (mine.has(g)) n++;
    return { c, score: n / Math.max(1, Math.min(mine.size, theirs.size)) };
  }).filter((x) => x.score >= 0.12).sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.c);
  if (!claims.length) return null;
  return (
    <div className="why-path">
      <button className="btn btn-ghost btn-sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}><Scale size={13} />为什么这样判断</button>
      {open && (
        <div className="why-path-body">
          {related.length ? related.map((c, i) => (
            <div key={i} className="small">
              <div className="row gap-6 wrap"><ClaimStatusBadge status={c.status} />{c.stake && <StakeBadge />}<span>{c.claim}</span></div>
              {c.finding && <div className="tiny muted" style={{ marginTop: 2 }}>检验后：{c.finding}</div>}
            </div>
          )) : <div className="small muted">这条路线没有直接对应的检验说法。</div>}
          <button className="btn btn-ghost btn-sm" onClick={onOpenTab}>看全部真实反馈和检验</button>
        </div>
      )}
    </div>
  );
}

const oddsTone: Record<string, string> = { 高: 'badge-green', 中: 'badge-amber', 低: 'badge-red' };

/** 结论先行: the recommended path and what the research concluded, before the detail. */
function VerdictCard({ life, reality }: { life: Life; reality?: RealityReport }) {
  const adj = reality?.adjudication;
  const pick = life.recommended && life.paths?.find((p) => p.name === life.recommended!.path);
  const conclusion = adj?.summary || reality?.implications?.[0] || '';
  if (!pick && !conclusion && !adj?.baseRate && !adj?.worstCase) return null;
  return (
    <section className="card card-pad verdict-card" style={{ marginBottom: 16 }}>
      <h3 className="sec-h"><Gavel size={16} />结论先行</h3>
      {pick && <div className="verdict-line"><span className="label">推荐先走</span><span className="small"><b>{pick.name}</b>{life.recommended!.why ? `：${life.recommended!.why}` : ''}</span></div>}
      {pick?.payoff?.smallestTest && <div className="verdict-line"><span className="label">先这样验证</span><span className="small">{pick.payoff.smallestTest}</span></div>}
      {conclusion && <div className="verdict-line"><span className="label">调研结论</span><span className="small">{conclusion}</span></div>}
      {adj?.baseRate && <div className="verdict-line"><span className="label">同类整体</span><span className="small">{adj.baseRate.referenceClass}：<b>{adj.baseRate.rate}</b><span className="tiny faint">（{adj.baseRate.source}）</span></span></div>}
      {adj?.worstCase && <div className="verdict-line"><span className="label">较坏情况</span><span className="small">{adj.worstCase}</span></div>}
    </section>
  );
}

/** The 孙学 lens as on an 探索 map; maps made before it keep their one-paragraph 孙学视角. */
function SunCard({ life }: { life: Life }) {
  const sun = life.sunLens;
  if (!sun) return life.sunView ? <section className="card card-pad sun-card sun-top"><h3 className="sec-h"><Target size={16} />孙学视角</h3><Markdown>{life.sunView}</Markdown></section> : null;
  return (
    <section className="card card-pad sun-card sun-top">
      <h3 className="sec-h"><Target size={16} />孙学视角：怎么赢面最高</h3>
      <p className="small">{sun.era}</p>
      <div className="sun-grid">
        <div><div className="label">正在长出来的增量</div><ul className="tight">{sun.increments?.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
        <div><div className="label">价值断点</div><ul className="tight">{sun.breakpoints?.map((b, i) => <li key={i}><b>{b.title}</b>：{b.detail}</li>)}</ul></div>
        <div><div className="label">核心叙事</div><p className="small">{sun.narrative}</p></div>
        <div><div className="label">全球格局</div><p className="small">{sun.global}</p></div>
      </div>
      {sun.firstMoves?.length > 0 && <><div className="label" style={{ marginTop: 12 }}>现在就能做的第一步</div><ol className="tight">{sun.firstMoves.map((x, i) => <li key={i}>{x}</li>)}</ol></>}
      {sun.risks?.length > 0 && <div className="risk-box"><AlertTriangle size={14} /><div><b>警惕：</b>{sun.risks.join('；')}</div></div>}
    </section>
  );
}

const milestoneTone = { reached: ['badge-green', '达到'], behind: ['badge-red', '落后'], no_record: ['', '没有记录'] } as const;

/** 里程碑对照: the plan's own signals against this map's to-dos and the journal of the last 30 days. */
function MilestoneCard({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const m = detail.map.meta.milestones as LifeMilestones | undefined;
  const run = async () => {
    setBusy(true);
    try { await api(`/maps/${detail.map.id}/life/milestones`, { body: {} }); onRefresh(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <section className="card card-pad">
      <h3 className="sec-h"><SearchCheck size={16} />里程碑对照</h3>
      {!m ? <p className="small muted">拿上面的信号对照这张地图最近 30 天的待办和日记：哪些达到、哪些落后、哪些根本没有记录。没有记录也是结论：计划没在被衡量。</p> : (
        <div className="col gap-10">
          {m.signals.map((x, i) => (
            <div key={i}>
              <div className="row gap-6 wrap"><span className={`badge ${milestoneTone[x.status][0]}`}>{milestoneTone[x.status][1]}</span><span className="small">{x.signal}</span></div>
              {x.evidence && <div className="tiny muted" style={{ marginTop: 2 }}>记录：「{x.evidence}」</div>}
              {x.next && <div className="tiny" style={{ marginTop: 2 }}>这个月：{x.next}</div>}
            </div>
          ))}
          {m.warnings.length > 0 && <div className="risk-box"><AlertTriangle size={14} /><div><b>已经出现的风险信号：</b>{m.warnings.map((w) => `${w.risk}（「${w.evidence}」）`).join('；')}</div></div>}
          <p className="tiny faint">对照了 {m.records} 条记录 · {m.at.slice(0, 10)}</p>
        </div>
      )}
      <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={run} disabled={busy}>{busy ? <Spinner /> : null}{m ? '重新对照' : '对照我的记录'}</button>
    </section>
  );
}

/** 须知 tab: what to have and know before starting, the same sections as an 探索 map's 须知. */
function LifeEssentialsTab({ detail, life, onRefresh }: { detail: MapDetail; life?: Life; onRefresh: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const e = detail.map.meta.lifeEssentials as LifeEssentials | undefined;
  const reality = detail.map.meta.reality as RealityReport | undefined;
  const generating = detail.map.meta.generation?.status === 'running';
  const run = async () => {
    setBusy(true);
    try { await api(`/maps/${detail.map.id}/life/essentials`, { body: {} }); onRefresh(); } catch (err) { ui.error(err); } finally { setBusy(false); }
  };
  if (!e || e.status === 'failed') {
    if (generating && !e) return <div className="col gap-16"><div className="skeleton" style={{ height: 140 }} /><div className="skeleton" style={{ height: 220 }} /></div>;
    return <Empty title={e?.status === 'failed' ? '须知没有生成成功' : '还没有须知'} action={<button className="btn btn-primary" onClick={run} disabled={busy || generating}>{busy ? <Spinner /> : null}{e?.status === 'failed' ? '重新生成' : '生成须知'}</button>}>
      {e?.status === 'failed' ? e.error : '开始之前要具备的条件、关键时间节点、该去问谁、费用、常见问题和权威渠道。'}
    </Empty>;
  }
  const options = (life?.paths ?? []).map((p) => ({ name: p.name, summary: p.summary, pros: [], cons: [], cost: p.cost, bestFor: p.fits, reversibility: p.reversibility, scores: [] }));
  return <Essentials atlas={{ ...e, options }} reality={reality} />;
}

function Overview({ detail, life, onOpenTab, onAsk, onRefresh }: { detail: MapDetail; life?: Life; onOpenTab: () => void; onAsk: (q: string) => void; onRefresh: () => void }) {
  const reality = detail.map.meta.reality as RealityReport | undefined;
  if (!life) {
    if (detail.map.meta.generation?.status === 'running') return <div className="col gap-16"><div className="skeleton" style={{ height: 140 }} /><div className="skeleton" style={{ height: 220 }} /></div>;
    return <Empty title="还没有概览" action={<RealityButton detail={detail} onStarted={onRefresh} label="调研并生成概览" />}>这张地图建于概览页上线之前。做一次真实反馈调研，会同时写出概览。</Empty>;
  }
  const busted = reality?.beliefs?.filter((b) => b.verdict === '不成立' || b.verdict === '部分成立') ?? [];
  return (
    <>
    <StaleBanner detail={detail} onRefresh={onRefresh} />
    <SunCard life={life} />
    <VerdictCard life={life} reality={reality} />
    <div style={{ marginBottom: 16 }}><TwoPathsSection mapId={detail.map.id} data={detail.map.meta.twoPaths} onRefresh={onRefresh} /></div>
    <LaborMindsetSection mapId={detail.map.id} data={detail.map.meta.laborMindset} generating={detail.map.meta.generation?.status === 'running'} onRefresh={onRefresh} />
    <div className="atlas-grid">
      <div className="col gap-16">
        <section className="card card-pad"><h3 className="sec-h"><Compass size={16} />你现在的位置</h3><Markdown>{life.situation}</Markdown></section>
        <section className="card card-pad"><h3 className="sec-h"><Target size={16} />这件事的本质</h3><Markdown>{life.coreProblem}</Markdown></section>
        {busted.length > 0 && (
          <section className="card card-pad">
            <h3 className="sec-h"><Scale size={16} />和常见说法不一样的地方</h3>
            <div className="col gap-10">{busted.slice(0, 4).map((b, i) => <div key={i}><div className="row gap-8 wrap"><span className={`badge ${b.verdict === '不成立' ? 'badge-red' : 'badge-amber'}`}>{b.verdict}</span><span className="small strong">{b.belief}</span></div><p className="small" style={{ marginTop: 4 }}>{b.reality}</p></div>)}</div>
            <button className="btn btn-sm btn-ghost" style={{ marginTop: 10 }} onClick={onOpenTab}>看证据和来源</button>
          </section>
        )}
        {life.paths?.length > 0 && (
          <section className="card card-pad">
            <h3 className="sec-h"><Route size={16} />可以走的路</h3>
            <div className="life-paths">{life.paths.map((p, i) => (
              <div key={i} className="card life-path">
                <div className="row between gap-8"><span className="strong">{p.name}</span><span className="row gap-6">{life.recommended?.path === p.name && <span className="badge badge-accent">推荐</span>}<span className={`badge ${oddsTone[p.odds] ?? ''}`}>成功率{p.odds}</span></span></div>
                <p className="small">{p.summary}</p>
                <p className="small reality-line"><b>真实情况：</b>{p.reality}</p>
                <p className="tiny muted">适合：{p.fits}　投入：{p.cost}</p>
                {p.reversibility && <p className="tiny muted">能否回头：{p.reversibility}</p>}
                <OptionLawChips o={p} />
                <WhyPath text={`${p.name} ${p.summary} ${p.reality}`} reality={reality} onOpenTab={onOpenTab} />
              </div>
            ))}</div>
            <OptionLawNotes options={life.paths} top={life.recommended?.path} />
          </section>
        )}
        <PayoffTable options={life.paths} />
      </div>
      <div className="col gap-16">
        {life.decisions?.length > 0 && <section className="card card-pad"><h3 className="sec-h"><Signpost size={16} />真正决定结果的选择</h3><div className="col gap-12">{life.decisions.map((d, i) => <div key={i}><div className="small strong">{d.question}</div><div className="small">{d.recommendation}</div><div className="tiny muted">{d.why}</div></div>)}</div></section>}
        {life.priorities?.length > 0 && <section className="card card-pad"><h3 className="sec-h"><ListOrdered size={16} />先后顺序</h3><ol className="tight">{life.priorities.map((p, i) => <li key={i} className="small"><b>{p.title}</b>：{p.why}</li>)}</ol></section>}
        {life.firstWeek?.length > 0 && <section className="card card-pad"><h3 className="sec-h"><CalendarCheck size={16} />这周就做</h3><ul className="tight">{life.firstWeek.map((x, i) => <li key={i} className="small">{x}</li>)}</ul></section>}
        {life.signals?.length > 0 && <section className="card card-pad"><h3 className="sec-h"><Flag size={16} />怎么知道走对了</h3><ul className="tight">{life.signals.map((x, i) => <li key={i} className="small">{x}</li>)}</ul></section>}
        {life.signals?.length > 0 && <MilestoneCard detail={detail} onRefresh={onRefresh} />}
        {life.risks?.length > 0 && <section className="card card-pad"><h3 className="sec-h"><AlertTriangle size={16} />风险和早期信号</h3><div className="col gap-10">{life.risks.map((r, i) => <div key={i}><div className="small strong">{r.risk}</div><div className="tiny muted">信号：{r.signal}　应对：{r.response}</div></div>)}</div></section>}
        <section className="card card-pad"><h3 className="sec-h"><Sparkles size={16} />接着问</h3><div className="col gap-6">
          {[life.recommended ? `「${life.recommended.path}」的最小验证具体怎么做，做到什么结果就该停？` : '按现在的条件，哪条路最值得先试，试多久该止损？', '调研里哪条反馈对我影响最大？', '把这周要做的事加进待办'].map((q) => <button key={q} className="suggestion" onClick={() => onAsk(q)}>{q}</button>)}
        </div></section>
      </div>
    </div>
    </>
  );
}

/** First view of a life map: the 全景 page and the field research behind it. */
export function LifeView({ detail, onAsk, onRefresh }: { detail: MapDetail; onAsk: (q: string) => void; onRefresh: () => void }) {
  const [tab, setTab] = useState<'overview' | 'essentials' | 'reality' | 'principles'>('overview');
  const life = detail.map.meta.life as Life | undefined;
  const root = detail.nodes.find((n) => !n.parentId);
  const goals = detail.nodes.filter((n) => n.kind === 'goal').length;
  const actions = detail.nodes.filter((n) => n.kind === 'action' || n.kind === 'habit');
  return (
    <div className="atlas">
      <div className="atlas-inner">
        <header className="atlas-hero">
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="tiny faint">人生规划{life?.generatedAt ? ` · ${life.generatedAt.slice(0, 10)}` : ''}{detail.map.meta.reality?.beliefs ? ` · 参考了 ${detail.map.meta.reality.searched?.platforms?.length ?? 0} 个平台的真实反馈` : ''}</div>
            <h1>{detail.map.title}</h1>
            {(detail.map.description || root?.summary) && <p className="hero-line">{detail.map.description || root?.summary}</p>}
          </div>
          <div className="hero-stats">
            <div><b>{life?.paths?.length ?? 0}</b><span>路线</span></div>
            <div><b>{goals}</b><span>目标</span></div>
            <div><b>{actions.filter((a) => a.status === 'done').length}/{actions.length}</b><span>行动完成</span></div>
          </div>
        </header>
        <LifeBanner detail={detail} onRefresh={onRefresh} />
        <TabList className="tabs atlas-tabs" role="tablist">
          <button className="tab" role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}><Sparkles size={14} />概览</button>
          <button className="tab" role="tab" aria-selected={tab === 'essentials'} onClick={() => setTab('essentials')}><ClipboardList size={14} />须知</button>
          <button className="tab" role="tab" aria-selected={tab === 'reality'} onClick={() => setTab('reality')}><Scale size={14} />真实反馈</button>
          <button className="tab" role="tab" aria-selected={tab === 'principles'} onClick={() => setTab('principles')}><Atom size={14} />第一性原理</button>
        </TabList>
        {tab === 'overview' ? <Overview detail={detail} life={life} onOpenTab={() => setTab('reality')} onAsk={onAsk} onRefresh={onRefresh} />
          : tab === 'essentials' ? <LifeEssentialsTab detail={detail} life={life} onRefresh={onRefresh} />
          : tab === 'reality' ? <RealityPanel detail={detail} onRefresh={onRefresh} />
          : <><FirstPrinciplesSection mapId={detail.map.id} state={detail.map.meta.firstPrinciples} start={startMapFirstPrinciples(detail.map.id)} onRefresh={onRefresh} intro="把这个目标拆到不能再拆的事实和基本量（时间、钱、供需、身体），检验常见说法，从零推出最大赢面的路径和最大的杠杆，再由另一轮审查找漏洞。会用到概览里的现状、路线和真实反馈。" /><div style={{ marginTop: 16 }}><TwoPathsSection mapId={detail.map.id} data={detail.map.meta.twoPaths} onRefresh={onRefresh} /></div></>}
      </div>
    </div>
  );
}
