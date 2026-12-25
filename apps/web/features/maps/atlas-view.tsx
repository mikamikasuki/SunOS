'use client';
import { TabList } from '@/components/tab-list';
import { AlertTriangle, Atom, Gavel, Layers, BookOpen, CheckCircle2, ListChecks, Scale, ShieldCheck, ChevronRight, Clock, Compass, Flag, Globe2, Lightbulb, MessageCircleQuestion, Radar, Route, Search, Sparkles, Target, Telescope, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Empty, Markdown, Progress, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import type { Atlas, Generation, MapDetail, MapNode, RealityReport } from '@/lib/types';
import { Checklist, DecisionMatrix, Essentials, intentLabel, optionTotals, SituationCard, type NeedAtlas } from './needs';
import { ScoutsPanel } from './scouts';
import { StaleBanner } from './stale';
import { FirstPrinciplesSection, startMapFirstPrinciples } from '@/features/thinking/first-principles';
import { TwoPathsSection } from '@/features/thinking/two-paths';
import { LaborMindsetSection } from '@/features/thinking/labor-mindset';
import { RealityPanel } from './reality';
import type { MapApi } from './use-map';
import { childrenIndex } from './use-map';

export type AtlasTab = 'overview' | 'landscape' | 'paths' | 'glossary' | 'frontier' | 'scouts' | 'options' | 'steps' | 'essentials' | 'sections' | 'reality' | 'principles';

interface AtlasSection { id: string; label: string; tags: string[] | null; items: { title: string; detail: string; tag?: string; source?: string }[] }

/** The domain pack's information sections (mechanisms, evidence, debates, cases, key numbers, and domain-specific ones). */
function Sections({ atlas }: { atlas: { sections?: AtlasSection[] } }) {
  const list = atlas.sections ?? [];
  const [active, setActive] = useState<string>(list[0]?.id ?? '');
  if (!list.length) return <Empty compact title="还没有深入板块">这张地图生成于深入板块上线之前，或这一步生成失败；点「继续生成」可以补上。</Empty>;
  const cur = list.find((s) => s.id === active) ?? list[0];
  const tone = (t?: string) => (!t ? '' : /强|指南|立即/.test(t) ? 'tone-green' : /中|有证据|24/.test(t) ? 'tone-blue' : /弱|有限|尽快/.test(t) ? 'tone-amber' : 'tone-red');
  return (
    <div className="atlas-sections">
      <TabList className="row wrap gap-6" role="tablist" aria-label="深入板块">{list.map((s) => <button key={s.id} role="tab" aria-selected={cur.id === s.id} className={`chip${cur.id === s.id ? ' chip-active' : ''}`} onClick={() => setActive(s.id)}>{s.label}<span className="faint">{s.items.length}</span></button>)}</TabList>
      <div className="section-items">
        {cur.items.map((it, i) => (
          <article key={i} className="card card-pad section-item">
            <div className="row gap-8"><h4 style={{ margin: 0 }}>{it.title}</h4>{it.tag && <span className={`badge ${tone(it.tag)}`}>{it.tag}</span>}</div>
            <p className="small" style={{ margin: '6px 0 0' }}>{it.detail}</p>
            {it.source && <div className="tiny faint" style={{ marginTop: 6 }}>出处：{it.source}</div>}
          </article>
        ))}
      </div>
    </div>
  );
}

const masteryLabel: Record<string, string> = { todo: '未学', doing: '学习中', done: '已掌握', skipped: '跳过' };

export function MasteryDot({ status }: { status: string }) {
  return <span className={`mastery-dot m-${status}`} title={masteryLabel[status]} />;
}

function GenerationBanner({ g, mapId, onResumed }: { g: Generation; mapId: string; onResumed: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try { await api(`/maps/${mapId}/resume`, { body: {} }); onResumed(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  if (g.status === 'done' && !g.errors?.length) return null;
  const dp = g.deepen;
  const pct = g.stage === 'reality' ? 4 : g.stage === 'overview' ? 8 : g.stage === 'branches' ? 10 + Math.round((g.branchesDone / Math.max(1, g.branchesTotal)) * 60) : g.stage === 'deepen' ? 72 + Math.round(((dp?.calls ?? 0) / Math.max(1, dp?.budget ?? 1)) * 18) : g.stage === 'reconcile' ? 90 : g.stage === 'paths' ? 94 : 100;
  return (
    <div className={`gen-banner${g.status === 'failed' ? ' failed' : ''}`}>
      {g.status === 'running' ? <Spinner /> : <AlertTriangle size={16} />}
      <div className="grow">
        <div className="small strong">
          {g.status === 'failed' ? '生成没有完全成功' : g.status === 'done' ? '部分分支生成失败' : g.stage === 'overview' ? '正在描绘领域全景…' : g.stage === 'branches' ? `正在深入每个分支（${g.branchesDone}/${g.branchesTotal}），同时整理深入板块…` : g.stage === 'deepen' ? `正在逐层深入关键要点（${dp?.calls ?? 0}/${dp?.budget ?? 0}，新增 ${dp?.added ?? 0} 个，去掉重复 ${dp?.duplicates ?? 0} 个）…` : g.stage === 'reconcile' ? '正在核对各部分的数字和说法是否一致…' : g.stage === 'reality' ? '正在搜集真实用户反馈：知乎、小红书、脉脉、一亩三分地、Reddit、Blind 和招聘数据…' : '正在规划学习路径…'}
        </div>
        {g.status === 'running' && g.workerActive === false ? <div className="tiny muted">后台生成已退出，可以继续生成。</div> : g.status === 'running' && <div className="tiny muted">内容会逐步出现，你可以先看已经完成的部分。联网调研较复杂时可能需要更久。</div>}
        {(g.errors?.length || g.error) && <div className="tiny" style={{ color: 'var(--red)' }}>{g.error ?? g.errors.join('；')}</div>}
        {g.status === 'running' && <div style={{ marginTop: 8 }}><Progress value={pct} /></div>}
      </div>
      {(g.status !== 'running' || g.workerActive === false) && <button className="btn btn-sm" onClick={resume} disabled={busy}>{busy ? <Spinner /> : null}继续生成</button>}
    </div>
  );
}

const stopReason: Record<string, string> = {
  diminishing: '连续几个要点都没有新内容，再往下只会重复',
  'no-candidates': '能展开的要点都已经展开过了',
  budget: '这一轮的次数用完了，还可以继续',
  standard: '',
};

/** Push the whole map one level deeper on demand, and say what the last round found. */
function DeepenBar({ detail, onStarted }: { detail: MapDetail; onStarted: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const g = detail.map.meta.generation as Generation | undefined;
  if (g?.status === 'running') return null;
  const last = g?.deepen;
  const run = async () => {
    setBusy(true);
    try { await api(`/maps/${detail.map.id}/deepen`, { body: { calls: 8 } }); onStarted(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="deepen-bar">
      <div className="grow small">
        {last?.calls ? <>上一轮展开了 {last.calls} 个要点，新增 {last.added} 个子要点{last.duplicates ? `，去掉 ${last.duplicates} 个重复` : ''}。{stopReason[last.stoppedBy] ? `${stopReason[last.stoppedBy]}。` : ''}</> : '想看得更细，可以让 AI 把最底层的要点再展开一层。'}
      </div>
      <button className="btn btn-sm" onClick={run} disabled={busy}>{busy ? <Spinner /> : <Layers size={14} />}再深入一层</button>
    </div>
  );
}

const beliefTone: Record<string, string> = { 成立: 'badge-green', 不成立: 'badge-red', 部分成立: 'badge-amber', 证据不足: '' };

/**
 * The overview used to stop at the background; the decisive parts lived in 真实反馈 and 可选方案. These cards bring
 * them forward: the conclusion first, then what the research overturned and how the options compare, each linking to
 * the full tab.
 */
function NeedDigest({ detail, atlas, onTab }: { detail: MapDetail; atlas: Atlas & NeedAtlas; onTab: (t: AtlasTab) => void }) {
  const reality = detail.map.meta.reality as RealityReport | undefined;
  const adj = reality?.adjudication;
  const options = atlas.options ?? [];
  const { totals, comparable, best } = optionTotals(atlas);
  const pickName = atlas.personal?.recommended || (best >= 0 ? options[best]?.name : '');
  const pick = options.find((o) => o.name === pickName);
  const beliefs = reality?.beliefs ?? [];
  const counts = (['成立', '部分成立', '不成立', '证据不足'] as const).map((v) => [v, beliefs.filter((b) => b.verdict === v).length] as const).filter(([, n]) => n > 0);
  // What the research overturned is the most useful part to see first.
  const overturned = [...beliefs.filter((b) => b.verdict === '不成立'), ...beliefs.filter((b) => b.verdict === '部分成立')].slice(0, 3);
  const signals = (reality?.signals ?? []).slice(0, 3);
  const conclusion = adj?.summary || reality?.implications?.[0] || '';
  if (!pick && !conclusion && !beliefs.length && !options.length) return null;
  return (
    <>
      {(pick || conclusion || adj?.worstCase || adj?.baseRate) && (
        <section className="card card-pad verdict-card" style={{ marginBottom: 16 }}>
          <h3 className="sec-h"><Gavel size={16} />结论先行</h3>
          {pick && <div className="verdict-line"><span className="label">{atlas.personal?.recommended ? '推荐给你' : '综合最高'}</span><span className="small"><b>{pick.name}</b>{pick.bestFor ? `：适合${pick.bestFor.replace(/^适合/, '')}` : ''}</span></div>}
          {conclusion && <div className="verdict-line"><span className="label">调研结论</span><span className="small">{conclusion}</span></div>}
          {adj?.baseRate && <div className="verdict-line"><span className="label">同类整体</span><span className="small">{adj.baseRate.referenceClass}：<b>{adj.baseRate.rate}</b><span className="tiny faint">（{adj.baseRate.source}）</span></span></div>}
          {adj?.worstCase && <div className="verdict-line"><span className="label">较坏情况</span><span className="small">{adj.worstCase}</span></div>}
          {!atlas.personal && atlas.situationQuestions?.length ? <p className="tiny faint" style={{ marginTop: 10 }}>这是通用结论。在下面填上你的情况，推荐会按你调整。</p> : null}
        </section>
      )}
      <div className="digest-grid">
        {beliefs.length > 0 && (
          <section className="card card-pad">
            <h3 className="sec-h"><Scale size={16} />真实反馈速览</h3>
            <div className="verdict-counts">{counts.map(([v, n]) => <span key={v} className={`badge ${beliefTone[v]}`}>{v} {n}</span>)}</div>
            {overturned.length > 0 && <div className="label">和常见说法不一样的地方</div>}
            {overturned.map((b, i) => <div key={i} className="digest-item"><div className="row gap-6 wrap"><span className={`badge ${beliefTone[b.verdict]}`}>{b.verdict}</span><span className="small strong">{b.belief}</span></div><div className="small muted clamp-3" style={{ marginTop: 3 }}>{b.reality}</div></div>)}
            {signals.length > 0 && <><div className="label" style={{ marginTop: 10 }}>硬数据</div><ul className="tight small">{signals.map((s, i) => <li key={i}>{s.metric}：<b>{s.value}</b></li>)}</ul></>}
            <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => onTab('reality')}>看全部真实反馈和检验 <ChevronRight size={14} /></button>
          </section>
        )}
        {options.length > 0 && (
          <section className="card card-pad">
            <h3 className="sec-h"><Scale size={16} />{atlas.intent === 'decide' ? '方案速览' : '可选方案速览'}</h3>
            {options.map((o, i) => (
              <div key={o.name} className="digest-item">
                <div className="row between gap-8"><span className="small strong" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{o.name}</span>{o.name === pickName && <span className="badge badge-accent" style={{ flex: 'none' }}>{atlas.personal?.recommended ? '推荐给你' : '综合最高'}</span>}</div>
                {comparable && <div className="row gap-8"><div className="score-bar grow"><span style={{ width: `${(totals[i] / 5) * 100}%` }} /></div><span className="tiny faint">{totals[i]} / 5</span></div>}
                {o.bestFor && <div className="tiny muted" style={{ marginTop: 4 }}>适合：{o.bestFor.replace(/^适合/, '')}</div>}
                {o.cost && <div className="tiny faint">投入：{o.cost}</div>}
              </div>
            ))}
            <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => onTab('options')}>{atlas.intent === 'decide' ? '看完整的方案对比' : '看每个方案的优缺点'} <ChevronRight size={14} /></button>
          </section>
        )}
      </div>
    </>
  );
}

/**
 * For a field being learned: what to study next and what to build. The path and the practice projects existed but
 * sat in other tabs, so the overview described the field without saying what to do (孙学：体验大于结论，多创造少消费).
 */
function LearnNext({ detail, atlas, onOpen, onTab }: { detail: MapDetail; atlas: Atlas; onOpen: (id: string) => void; onTab: (t: AtlasTab) => void }) {
  const byId = new Map(detail.nodes.map((n) => [n.id, n]));
  const path = atlas.paths?.[0];
  const next = (path?.steps ?? []).filter((s) => byId.get(s.nodeId) && byId.get(s.nodeId)!.status !== 'done').slice(0, 3);
  const projects = detail.nodes.filter((n) => n.kind === 'project').slice(0, 4);
  const concepts = detail.nodes.filter((n) => n.kind === 'concept');
  const done = concepts.filter((n) => n.status === 'done').length;
  if (!next.length && !projects.length) return null;
  return (
    <div className="digest-grid">
      {next.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><Route size={16} />接下来学什么</h3>
          <p className="tiny muted" style={{ marginBottom: 8 }}>按「{path!.name}」的顺序，已掌握 {done}/{concepts.length} 个要点。</p>
          {next.map((s) => (
            <button key={s.nodeId} className="branch-link" onClick={() => onOpen(s.nodeId)}>
              <MasteryDot status={byId.get(s.nodeId)?.status ?? 'todo'} />
              <span className="grow" style={{ minWidth: 0, textAlign: 'left' }}><span className="small strong" style={{ display: 'block' }}>{s.title}</span><span className="tiny muted">{s.why}</span></span>
              <ChevronRight size={14} className="faint" />
            </button>
          ))}
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 6 }} onClick={() => onTab('paths')}>看完整的学习路径 <ChevronRight size={14} /></button>
        </section>
      )}
      {projects.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><Flag size={16} />做出来才算学会</h3>
          <p className="tiny muted" style={{ marginBottom: 8 }}>每个分支配了一个能检验掌握程度的小实践。做出一个能给别人看的结果，比再读一门课更能说明你是否适合这条路。</p>
          {projects.map((p) => (
            <button key={p.id} className="branch-link" onClick={() => onOpen(p.id)}>
              <MasteryDot status={p.status} />
              <span className="grow" style={{ minWidth: 0, textAlign: 'left' }}><span className="small strong" style={{ display: 'block' }}>{p.title}</span><span className="tiny muted clamp-2">{p.summary}</span></span>
              <ChevronRight size={14} className="faint" />
            </button>
          ))}
        </section>
      )}
    </div>
  );
}

function Overview({ detail, atlas, onAsk, onOpen, onRefresh, onTab }: { detail: MapDetail; atlas: Atlas & NeedAtlas & { sunLens?: any }; onAsk: (q: string) => void; onOpen: (id: string) => void; onRefresh: () => void; onTab: (t: AtlasTab) => void }) {
  const root = detail.nodes.find((n) => !n.parentId);
  const branches = detail.nodes.filter((n) => n.parentId === root?.id).sort((a, b) => a.position - b.position);
  const sun = atlas.sunLens;
  return (
    <>
    <StaleBanner detail={detail} onRefresh={onRefresh} />
    {/* The 孙学 lens leads the page, full width, before the facts it reframes. */}
    {sun && (
          <section className="card card-pad sun-card sun-top">
            <h3 className="sec-h"><Target size={16} />孙学视角：{!atlas.intent || atlas.intent === 'learn' ? '学这个怎么赢' : '怎么赢面最高'}</h3>
            <p className="small">{sun.era}</p>
            <div className="sun-grid">
              <div><div className="label">正在长出来的增量</div><ul className="tight">{sun.increments?.map((x: string, i: number) => <li key={i}>{x}</li>)}</ul></div>
              <div><div className="label">价值断点</div><ul className="tight">{sun.breakpoints?.map((b: { title: string; detail: string }, i: number) => <li key={i}><b>{b.title}</b>：{b.detail}</li>)}</ul></div>
              <div><div className="label">核心叙事</div><p className="small">{sun.narrative}</p></div>
              <div><div className="label">全球格局</div><p className="small">{sun.global}</p></div>
            </div>
            <div className="label" style={{ marginTop: 12 }}>现在就能做的第一步</div>
            <ol className="tight">{sun.firstMoves?.map((x: string, i: number) => <li key={i}>{x}</li>)}</ol>
            {sun.risks?.length > 0 && <div className="risk-box"><AlertTriangle size={14} /><div><b>警惕：</b>{sun.risks.join('；')}</div></div>}
          </section>
        )}
    {atlas.intent && atlas.intent !== 'learn' ? <NeedDigest detail={detail} atlas={atlas} onTab={onTab} /> : <LearnNext detail={detail} atlas={atlas} onOpen={onOpen} onTab={onTab} />}
    {/* Full width: two columns of long text do not fit inside one column of the grid below. */}
    {atlas.intent && atlas.intent !== 'learn' && <div style={{ marginBottom: 16 }}><TwoPathsSection mapId={detail.map.id} data={detail.map.meta.twoPaths} onRefresh={onRefresh} /></div>}
    <LaborMindsetSection mapId={detail.map.id} data={detail.map.meta.laborMindset} generating={detail.map.meta.generation?.status === 'running'} onRefresh={onRefresh} />
    <div className="atlas-grid">
      <div className="col gap-16">
        {atlas.intent && atlas.intent !== 'learn' && <SituationCard detail={detail} atlas={atlas} onUpdated={onRefresh} />}
        {root?.notes ? <section className="card card-pad"><h3 className="sec-h"><BookOpen size={16} />{!atlas.intent || atlas.intent === 'learn' ? '这个领域是什么' : '全面了解'}</h3><Markdown>{root.notes}</Markdown>{atlas.whyLearn && <div className="why"><b>为什么值得学：</b>{atlas.whyLearn}</div>}</section>
          : <section className="card card-pad"><div className="skeleton" style={{ height: 120 }} /></section>}
        {atlas.history?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><Clock size={16} />发展简史</h3>
            <div className="history">{atlas.history.map((h, i) => <div key={i} className="h-item"><span className="h-when">{h.when}</span><span className="small">{h.event}</span></div>)}</div>
          </section>
        ) : null}
        {atlas.misconceptions?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><Lightbulb size={16} />初学者常见误解</h3>
            <div className="col gap-12">{atlas.misconceptions.map((m, i) => <div key={i} className="myth"><div className="small"><span className="badge badge-red">误解</span> {m.myth}</div><div className="small"><span className="badge badge-green">事实</span> {m.truth}</div></div>)}</div>
          </section>
        ) : null}
      </div>
      <div className="col gap-16">
        <section className="card card-pad"><h3 className="sec-h"><Compass size={16} />{!atlas.intent || atlas.intent === 'learn' ? '主要分支' : '需要了解的方面'}</h3>
          <div className="col gap-2">{branches.map((b, i) => (
            <button key={b.id} className="branch-link" onClick={() => onOpen(b.id)}>
              <span className="b-idx">{i + 1}</span><span className="grow truncate">{b.title}</span>
              {b.data.level && <span className="badge">{b.data.level}</span>}
              <span className="tiny faint">{b.progress?.total ? `${Math.round((b.progress.done / b.progress.total) * 100)}%` : ''}</span><ChevronRight size={14} className="faint" />
            </button>
          ))}</div>
        </section>
        {atlas.starterQuestions?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><MessageCircleQuestion size={16} />好问题，从这里开始</h3>
            <div className="col gap-6">{atlas.starterQuestions.map((q, i) => <button key={i} className="suggestion" onClick={() => onAsk(q)}>{q}</button>)}</div>
          </section>
        ) : null}
        {atlas.people?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><Users size={16} />关键人物与机构</h3>
            <div className="col gap-12">{atlas.people.map((p, i) => <div key={i}><div className="small strong">{p.name}</div><div className="tiny muted">{p.contribution}</div></div>)}</div>
          </section>
        ) : null}
        {atlas.adjacent?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><Globe2 size={16} />相邻领域</h3>
            <div className="col gap-8">{atlas.adjacent.map((a, i) => <div key={i}><span className="badge badge-blue">{a.field}</span> <span className="tiny muted">{a.relation}</span></div>)}</div>
          </section>
        ) : null}
      </div>
    </div>
    </>
  );
}

function ConceptRow({ node, kids, onOpen, depth = 0 }: { node: MapNode; kids: Map<string | null, MapNode[]>; onOpen: (id: string) => void; depth?: number }) {
  const children = kids.get(node.id) ?? [];
  return (
    <>
      <button className={`concept-row${node.kind === 'project' ? ' project' : ''}`} style={{ paddingLeft: 10 + depth * 18 }} onClick={() => onOpen(node.id)}>
        <MasteryDot status={node.status} />
        <span className={`grow truncate${node.status === 'done' ? ' faint' : ''}`}>{node.kind === 'project' && <Flag size={12} style={{ display: 'inline', marginRight: 4, verticalAlign: -1 }} />}{node.title}</span>
        {node.data.source?.scoutId && <Radar size={12} className="faint" />}
        {node.data.lessons?.length ? <BookOpen size={12} className="faint" /> : null}
        {node.data.level && node.data.level !== '入门' && <span className={`lvl lvl-${node.data.level}`}>{node.data.level}</span>}
        {node.data.estimate && <span className="tiny faint hide-mobile">{node.data.estimate}</span>}
      </button>
      {children.map((c) => <ConceptRow key={c.id} node={c} kids={kids} onOpen={onOpen} depth={depth + 1} />)}
    </>
  );
}

function Landscape({ detail, onOpen }: { detail: MapDetail; onOpen: (id: string) => void }) {
  const kids = useMemo(() => childrenIndex(detail.nodes), [detail.nodes]);
  const root = detail.nodes.find((n) => !n.parentId);
  const branches = kids.get(root?.id ?? null) ?? [];
  const [filter, setFilter] = useState<'all' | 'todo' | 'doing'>('all');
  const visible = (n: MapNode) => filter === 'all' || n.status === filter;
  if (!branches.length) return <Empty icon={<Compass />} title="分支还在生成中" />;
  return (
    <>
      <div className="row gap-6" style={{ marginBottom: 14 }}>
        {(['all', 'todo', 'doing'] as const).map((f) => <button key={f} className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === 'all' ? '全部' : f === 'todo' ? '未学' : '学习中'}</button>)}
        <span className="tiny faint" style={{ marginLeft: 8 }}><MasteryDot status="todo" /> 未学　<MasteryDot status="doing" /> 学习中　<MasteryDot status="done" /> 已掌握</span>
      </div>
      <div className="unit-grid">
        {branches.map((b, i) => {
          const items = (kids.get(b.id) ?? []).filter(visible);
          const pct = b.progress?.total ? Math.round((b.progress.done / b.progress.total) * 100) : 0;
          return (
            <section key={b.id} className="card unit">
              <button className="unit-head" onClick={() => onOpen(b.id)}>
                <span className="unit-idx">{i + 1}</span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="strong">{b.title}</div>
                  <div className="tiny muted clamp-2">{b.summary.split('\n')[0]}</div>
                </div>
                {b.data.level && <span className="badge">{b.data.level}</span>}
              </button>
              <div className="unit-progress"><Progress value={pct} tone={pct === 100 ? 'green' : undefined} /><span className="tiny faint">{b.progress?.done ?? 0}/{b.progress?.total ?? 0}</span></div>
              <div className="unit-list">
                {!(kids.get(b.id) ?? []).length && <div className="tiny faint pulse" style={{ padding: '6px 10px' }}>正在展开这个分支…</div>}
                {items.map((c) => <ConceptRow key={c.id} node={c} kids={kids} onOpen={onOpen} />)}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}

function Paths({ detail, atlas, onOpen }: { detail: MapDetail; atlas: Atlas; onOpen: (id: string) => void }) {
  const ui = useUi();
  const byId = useMemo(() => new Map(detail.nodes.map((n) => [n.id, n])), [detail.nodes]);
  if (!atlas.paths?.length) return <Empty icon={<Route />} title="学习路径还没生成" >分支全部展开后会自动规划学习路径。</Empty>;
  const toTasks = async (steps: { title: string; why: string; nodeId: string }[]) => {
    const next = steps.filter((s) => byId.get(s.nodeId)?.status !== 'done').slice(0, 3);
    if (!next.length) return ui.toast('这条路径上的内容都已掌握 🎉');
    try { await api(`/maps/${detail.map.id}/actions`, { body: { items: next.map((s, i) => ({ title: `学习：${s.title}`, reason: s.why, nodeId: s.nodeId, dueInDays: i * 2 })) } }); await invalidate('/tasks', '/dashboard'); ui.toast(`已把接下来的 ${next.length} 步加入待办`, 'success'); }
    catch (e) { ui.error(e); }
  };
  return (
    <div className="paths-list">
      {atlas.paths.map((p, i) => {
        const done = p.steps.filter((s) => byId.get(s.nodeId)?.status === 'done').length;
        return (
          <section key={i} className="card card-pad path">
            <div className="row between wrap gap-12">
              <div>
                <h3 style={{ fontSize: 16 }}>{p.name}</h3>
                <div className="tiny muted">{p.audience} · 约 {p.duration} · 已完成 {done}/{p.steps.length}</div>
              </div>
              <button className="btn btn-sm" onClick={() => toTasks(p.steps)}><CheckCircle2 />把接下来 3 步加入待办</button>
            </div>
            <p className="small muted" style={{ marginTop: 8 }}>{p.description}</p>
            <ol className="path-steps">
              {p.steps.map((s, j) => {
                const node = byId.get(s.nodeId);
                return (
                  <li key={j} className={node?.status === 'done' ? 'done' : ''}>
                    <button onClick={() => onOpen(s.nodeId)}><MasteryDot status={node?.status ?? 'todo'} /><span className="strong small">{s.title}</span></button>
                    <div className="tiny muted">{s.why}</div>
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

function Glossary({ atlas, detail, onOpen }: { atlas: Atlas; detail: MapDetail; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const terms = (atlas.glossary ?? []).filter((t) => !q || t.term.includes(q) || t.definition.includes(q));
  const find = (term: string) => detail.nodes.find((n) => n.title.includes(term) || term.includes(n.title));
  return (
    <div className="narrow-col">
      <div className="input-group" style={{ marginBottom: 14 }}><Search /><input className="input" placeholder="搜索术语" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="card">{terms.map((t, i) => {
        const node = find(t.term);
        return (
          <div key={i} className="term">
            <div className="strong">{t.term}{node && <button className="link tiny" style={{ marginLeft: 8 }} onClick={() => onOpen(node.id)}>去学习 ›</button>}</div>
            <div className="small muted">{t.definition}</div>
          </div>
        );
      })}{!terms.length && <Empty compact title="没有匹配的术语" />}</div>
    </div>
  );
}

function Frontier({ atlas, detail, onOpen, onScouts }: { atlas: Atlas; detail: MapDetail; onOpen: (id: string) => void; onScouts: () => void }) {
  const groups = detail.nodes.filter((n) => ['前沿动态', '争议与开放问题', '孙学机会', '斥候发现'].includes(n.title));
  return (
    <div className="narrow-col col gap-16">
      {atlas.frontier?.length ? (
        <section className="card card-pad"><h3 className="sec-h"><Telescope size={16} />前沿方向与未解问题</h3>
          <div className="col gap-12">{atlas.frontier.map((f, i) => <div key={i}><div className="small strong">{f.question}</div><div className="tiny muted">{f.note}</div></div>)}</div>
          <p className="tiny faint" style={{ marginTop: 12 }}>这些内容来自生成地图时模型已有的知识，可能不是最新的。派出「前沿追踪」斥候可以定期联网更新。</p>
        </section>
      ) : null}
      {groups.map((g) => {
        const items = detail.nodes.filter((n) => n.parentId === g.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return (
          <section key={g.id} className="card card-pad"><h3 className="sec-h"><Radar size={16} />{g.title}<span className="badge">{items.length}</span></h3>
            <div className="col gap-2">{items.map((n) => <button key={n.id} className="branch-link" onClick={() => onOpen(n.id)}><MasteryDot status={n.status} /><span className="grow truncate">{n.title}</span><span className="tiny faint">{n.createdAt.slice(5, 10)}</span></button>)}</div>
          </section>
        );
      })}
      {!groups.length && <Empty icon={<Radar />} title="还没有斥候的发现" action={<button className="btn btn-primary" onClick={onScouts}><Radar />派出斥候</button>}>斥候会联网追踪新进展、梳理争议、寻找机会，发现会出现在这里。</Empty>}
    </div>
  );
}

export function AtlasView({ detail, tab, onTab, onOpen, onAsk, onRefresh, api: mapApi }: { detail: MapDetail; onRefresh: () => void; api: MapApi; tab: AtlasTab; onTab: (t: AtlasTab) => void; onOpen: (id: string) => void; onAsk: (q: string) => void }) {
  const atlas: Atlas & NeedAtlas & { sunLens?: unknown } = detail.map.meta.atlas ?? {};
  const need = Boolean(atlas.intent && atlas.intent !== 'learn');
  const generation: Generation | undefined = detail.map.meta.generation;
  const concepts = detail.nodes.filter((n) => n.kind === 'concept');
  const mastered = concepts.filter((n) => n.status === 'done').length;
  const learning = concepts.filter((n) => n.status === 'doing').length;
  const realityTab = detail.map.meta.reality?.beliefs || need ? [{ id: 'reality' as AtlasTab, label: '真实反馈', icon: <Scale size={14} /> }] : [];
  const principlesTab = [{ id: 'principles' as AtlasTab, label: '第一性原理', icon: <Atom size={14} /> }];
  const tabs: { id: AtlasTab; label: string; icon: React.ReactNode }[] = need ? [
    { id: 'overview', label: '概览', icon: <Sparkles size={14} /> },
    ...realityTab,
    ...principlesTab,
    ...(atlas.options?.length ? [{ id: 'options' as AtlasTab, label: atlas.intent === 'decide' ? '方案对比' : '可选方案', icon: <Scale size={14} /> }] : []),
    ...(atlas.steps?.length ? [{ id: 'steps' as AtlasTab, label: '行动清单', icon: <ListChecks size={14} /> }] : []),
    { id: 'essentials', label: '须知', icon: <ShieldCheck size={14} /> },
    { id: 'landscape', label: '详细了解', icon: <Compass size={14} /> },
    ...((atlas as any).sections?.length ? [{ id: 'sections' as AtlasTab, label: '深入板块', icon: <Layers size={14} /> }] : []),
    { id: 'frontier', label: '最新动态', icon: <Telescope size={14} /> },
    { id: 'scouts', label: '斥候', icon: <Radar size={14} /> },
  ] : [
    { id: 'overview', label: '概览', icon: <Sparkles size={14} /> },
    ...realityTab,
    ...principlesTab,
    { id: 'landscape', label: '知识全景', icon: <Compass size={14} /> },
    ...((atlas as any).sections?.length ? [{ id: 'sections' as AtlasTab, label: '深入板块', icon: <Layers size={14} /> }] : []),
    { id: 'paths', label: '学习路径', icon: <Route size={14} /> },
    { id: 'glossary', label: '关键词', icon: <BookOpen size={14} /> },
    { id: 'frontier', label: '前沿与发现', icon: <Telescope size={14} /> },
    { id: 'scouts', label: '斥候', icon: <Radar size={14} /> },
  ];
  return (
    <div className="atlas">
      <div className="atlas-inner">
        <header className="atlas-hero">
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="tiny faint">{need ? `探索 · ${intentLabel[atlas.intent!]}` : '知识地图'}{atlas.sources?.length ? ` · 已联网核实 ${atlas.sources.length} 个来源` : ''}</div>
            <h1>{detail.map.title}</h1>
            {(atlas.oneLiner || detail.map.description) && <p className="hero-line">{atlas.oneLiner || detail.map.description}</p>}
          </div>
          <div className="hero-stats">
            {need ? <>
              <div><b>{atlas.options?.length ?? 0}</b><span>方案</span></div>
              <div><b>{atlas.stepsDone?.length ?? 0}/{atlas.steps?.length ?? 0}</b><span>步骤完成</span></div>
              <div><b>{concepts.length}</b><span>要点</span></div>
            </> : <>
              <div><b>{concepts.length}</b><span>知识点</span></div>
              <div><b>{learning}</b><span>学习中</span></div>
              <div><b>{mastered}</b><span>已掌握</span></div>
            </>}
          </div>
        </header>
        {generation && <GenerationBanner g={generation} mapId={detail.map.id} onResumed={onRefresh} />}
        <TabList className="tabs atlas-tabs" role="tablist">
          {tabs.map((t) => <button key={t.id} className="tab" role="tab" aria-selected={tab === t.id} onClick={() => onTab(t.id)}>{t.icon}{t.label}</button>)}
        </TabList>
        {tab === 'overview' && (detail.map.meta.reality?.beliefs && !atlas.overview
          ? <RealityPanel detail={detail} onRefresh={onRefresh} />
          : <Overview detail={detail} atlas={atlas} onAsk={onAsk} onOpen={onOpen} onRefresh={onRefresh} onTab={onTab} />)}
        {tab === 'options' && <><DecisionMatrix atlas={atlas} />{atlas.intent && atlas.intent !== 'learn' && <div style={{ marginTop: 16 }}><TwoPathsSection mapId={detail.map.id} data={detail.map.meta.twoPaths} onRefresh={onRefresh} /></div>}</>}
        {tab === 'sections' && <Sections atlas={atlas as any} />}
        {tab === 'reality' && <RealityPanel detail={detail} onRefresh={onRefresh} />}
        {tab === 'principles' && <FirstPrinciplesSection mapId={detail.map.id} state={detail.map.meta.firstPrinciples} start={startMapFirstPrinciples(detail.map.id)} onRefresh={onRefresh}
          intro={need ? '把这个问题拆到不能再拆的事实和基本量，检验大家默认的说法，再从零推出结论、找出常规思路漏掉的路和最大的杠杆，最后由另一轮审查找漏洞。会用到地图里的方案、你的情况和真实反馈。' : '找出决定这个领域怎么运作的底层事实，从它们推出怎么学最有效、学会以后怎样用它赢，并由另一轮审查找漏洞。'} />}
        {tab === 'steps' && <Checklist detail={detail} atlas={atlas} api={mapApi} />}
        {tab === 'essentials' && <Essentials atlas={atlas} reality={detail.map.meta.reality as RealityReport | undefined} />}
        {tab === 'landscape' && <>{detail.map.kind === 'knowledge' && <DeepenBar detail={detail} onStarted={onRefresh} />}<Landscape detail={detail} onOpen={onOpen} /></>}
        {tab === 'paths' && <Paths detail={detail} atlas={atlas} onOpen={onOpen} />}
        {tab === 'glossary' && <Glossary atlas={atlas} detail={detail} onOpen={onOpen} />}
        {tab === 'frontier' && <Frontier atlas={atlas} detail={detail} onOpen={onOpen} onScouts={() => onTab('scouts')} />}
        {tab === 'scouts' && <ScoutsPanel detail={detail} onAsk={onAsk} />}
      </div>
    </div>
  );
}

