'use client';
import { Atom, BookmarkPlus, Calculator, Check, CheckCircle2, ListPlus, Footprints, GitBranch, Layers, Lightbulb, Microscope, Milestone, RefreshCw, Scale, SearchCheck, Target, TriangleAlert, Waves } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Empty, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import { firstStepTitle } from '@/lib/first-principles-ask';
import { addDays, localDate } from '@/lib/format';
import type { LawCheck, ModelRef, Premortem } from '@/lib/types';
import { PremortemList, premortemConditions } from './premortem';
import { LawChecks } from './law-checks';

export interface FirstPrinciples {
  topic: string; at: string;
  goal: { win: string; horizon: string; constraints: string[] };
  fundamentals: { id: string; truth: string; kind: string; whyBedrock: string; evidence: string; confidence: '确定' | '较确定' | '待核实'; flagged?: string }[];
  quantities: { name: string; value: string; source: string; status: '有出处' | '估算' | '未知' }[];
  assumptions: { belief: string; origin: string; verdict: '成立' | '不成立' | '取决于条件'; reason: string; condition?: string }[];
  /** 多学科透视, added 2026-11-17; absent in older analyses. */
  scout?: { candidates: { theory: string; discipline: string; claim: string; inCatalog: boolean; origin: string; url?: string; why: string; uses: string[] }[]; searched: boolean; dropped: number };
  lenses?: { id: string; discipline: string; theory: string; inCatalog: boolean; origin?: string; url?: string; mechanism: string; premise?: string; application: string; uses: string[]; implication: string; direction: '有利' | '不利' | '取决于条件'; flagged?: string }[];
  crossLinks?: { kind: '冲突' | '叠加'; lenses: string[]; explanation: string; resolution: string }[];
  ledger?: { option: string; pros: { point: string; cites: string[] }[]; cons: { point: string; cites: string[] }[]; netView: string }[];
  effects?: { order: 2 | 3; effect: string; via: string[]; horizon: string }[];
  essence?: { surface: string; layers: { why: string; answer: string; uses: string[] }[]; chain: { from: string; to: string; how: string }[]; core: string; coreWhy: string; uses: string[]; flagged?: string };
  backToNeed?: { need: string; answer: string; why: string; plan: { when: string; action: string; check: string }[]; notFor: string };
  rebuild: { step: string; uses: string[]; reasoning: string }[];
  estimate: { question: string; formula: string; inputs: { name: string; value: string; source: string }[]; result: string; sensitivity: string } | null;
  conclusion: string;
  nonConsensus: { option: string; why: string; risk: string }[];
  leverage: { lever: string; effect: string }[];
  firstStep: string;
  lawChecks?: LawCheck[];
  premortem?: Premortem[];
  review: { issues: { target: string; problem: string; fix: string }[]; unknowns: { question: string; howToFind: string; wouldChange: string }[]; confidence: '高' | '中' | '低'; confidenceWhy: string; verdict: string };
}
export type FirstPrinciplesState = (FirstPrinciples & { status: 'done' }) | { status: 'running'; stage?: string; startedAt?: string; previous?: FirstPrinciples | null } | { status: 'failed'; error?: string; previous?: FirstPrinciples | null };

const verdictTone: Record<string, string> = { 成立: 'badge-green', 不成立: 'badge-red', 取决于条件: 'badge-amber' };
const confidenceTone: Record<string, string> = { 确定: 'badge-green', 较确定: 'badge-blue', 待核实: 'badge-amber', 高: 'badge-green', 中: 'badge-blue', 低: 'badge-red' };
const statusTone: Record<string, string> = { 有出处: 'badge-green', 估算: 'badge-amber', 未知: 'badge-red' };
const directionTone: Record<string, string> = { 有利: 'badge-green', 不利: 'badge-red', 取决于条件: 'badge-amber' };

/** What a first-principles analysis found, laid out from conclusion to evidence. */
export function FirstPrinciplesView({ fp, mapId }: { fp: FirstPrinciples; mapId?: string }) {
  const facts = new Map(fp.fundamentals.map((f) => [f.id, f]));
  const lensById = new Map((fp.lenses ?? []).map((x) => [x.id, x]));
  return (
    <div className="col gap-16 fp">
      <section className="card card-pad sun-card sun-top">
        <h3 className="sec-h"><Target size={16} />从第一性原理推出的结论<span className={`badge ${confidenceTone[fp.review.confidence]}`} style={{ marginLeft: 8 }}>可信度{fp.review.confidence}</span></h3>
        <p style={{ fontSize: 15, lineHeight: 1.7 }}>{fp.review.verdict || fp.conclusion}</p>
        {fp.review.verdict && fp.review.verdict !== fp.conclusion && fp.conclusion && <p className="small muted" style={{ marginTop: 6 }}>审查前的结论：{fp.conclusion}</p>}
        {fp.review.confidenceWhy && <p className="tiny faint" style={{ marginTop: 6 }}>{fp.review.confidenceWhy}</p>}
        {fp.goal.win && <div className="verdict-line" style={{ marginTop: 10 }}><span className="label">什么算赢</span><span className="small">{fp.goal.win}{fp.goal.horizon ? `（${fp.goal.horizon}）` : ''}</span></div>}
        {fp.goal.constraints.length > 0 && <div className="verdict-line"><span className="label">输不起的底线</span><span className="small">{fp.goal.constraints.join('；')}</span></div>}
        <SaveConclusion fp={fp} mapId={mapId} />
      </section>

      {fp.lawChecks ? <LawChecks checks={fp.lawChecks} passed /> : null}
      {fp.firstStep && <FirstStep fp={fp} mapId={mapId} />}
      {fp.premortem?.length ? <section className="card card-pad"><PremortemList items={fp.premortem} /></section> : null}

      <section className="card card-pad">
        <h3 className="sec-h"><Atom size={16} />拆到不能再拆的事实</h3>
        <div className="fp-facts">{fp.fundamentals.map((f) => (
          <div key={f.id} className={`fp-fact${f.flagged ? ' flagged' : ''}`}>
            <div className="row gap-6 wrap"><span className="fp-id">{f.id}</span><span className="badge">{f.kind}</span><span className={`badge ${confidenceTone[f.confidence]}`}>{f.confidence}</span></div>
            <div className="small strong" style={{ marginTop: 6 }}>{f.truth}</div>
            <div className="tiny muted" style={{ marginTop: 4 }}>为什么是底层：{f.whyBedrock}</div>
            <div className="tiny faint">依据：{f.evidence}</div>
            {f.flagged && <div className="tiny" style={{ color: 'var(--amber, #c58a00)', marginTop: 4 }}><TriangleAlert size={11} /> {f.flagged}</div>}
          </div>
        ))}</div>
      </section>

      {fp.quantities.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><Calculator size={16} />决定结果的基本量</h3>
          <div className="table-wrap"><table className="table wrap-table" style={{ minWidth: 520 }}>
            <colgroup><col style={{ width: '28%' }} /><col style={{ width: '27%' }} /><col style={{ width: '12%' }} /><col style={{ width: '33%' }} /></colgroup>
            <thead><tr><th>基本量</th><th>数值</th><th>状态</th><th>出处</th></tr></thead>
            <tbody>{fp.quantities.map((q, i) => <tr key={i}><td className="strong">{q.name}</td><td>{q.value}</td><td><span className={`badge ${statusTone[q.status]}`}>{q.status}</span></td><td className="tiny muted">{q.source}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}

      {fp.assumptions.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><Scale size={16} />常见说法经得起推敲吗</h3>
          <div className="col gap-10">{fp.assumptions.map((a, i) => (
            <div key={i} className="belief">
              <div className="row gap-8 wrap"><span className={`badge ${verdictTone[a.verdict]}`}>{a.verdict}</span><span className="small strong">{a.belief}</span><span className="tiny faint">来自{a.origin}</span></div>
              <p className="small" style={{ marginTop: 4 }}>{a.reason}</p>
              {a.condition && <p className="tiny muted">成立的条件：{a.condition}</p>}
            </div>
          ))}</div>
        </section>
      )}

      {/* 多学科透视: each established theory applied to this case, with the facts it rests on. */}
      {fp.lenses && fp.lenses.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><Layers size={16} />多学科透视<span className="tiny faint" style={{ marginLeft: 8 }}>{new Set(fp.lenses.map((x) => x.discipline)).size} 个学科 · {fp.lenses.length} 条理论</span></h3>
          {fp.scout && fp.scout.candidates.length > 0 && (
            <details style={{ margin: '2px 0 10px' }}>
              <summary className="small muted">先在 {new Set(fp.scout.candidates.map((c) => c.discipline)).size} 个学科里检索了 {fp.scout.candidates.length} 条理论{fp.scout.searched ? '，目录外的已上网核对出处' : ''}，下面挑出真正用得上的逐条分析</summary>
              <div className="row gap-4 wrap" style={{ marginTop: 6 }}>{fp.scout.candidates.map((c) => (
                <span key={c.theory} className={`badge ${c.inCatalog ? 'badge-outline' : 'badge-amber'}`} title={`${c.discipline}：${c.claim}${c.inCatalog ? '' : `\n出处：${c.origin}`}\n适用：${c.why}`}>{c.theory}</span>
              ))}</div>
            </details>
          )}
          <div className="col gap-10">{fp.lenses.map((x) => (
            <div key={x.id} className="digest-item">
              <div className="row gap-6 wrap"><span className="fp-id">{x.id}</span><span className="badge">{x.discipline}</span><span className="small strong">{x.theory}</span>{!x.inCatalog && (x.url
                ? <a className="badge badge-outline" href={x.url} target="_blank" rel="noreferrer" title={x.origin}>目录外 · 已检索出处</a>
                : <span className="badge badge-amber" title={x.origin ? `出处（模型给出，未联网核对）：${x.origin}` : '这条理论不在系统的理论目录里，名称和内容请自行核实'}>{x.origin ? '目录外 · 出处待核实' : '目录外，待核实'}</span>)}<span className={`badge ${directionTone[x.direction]}`}>{x.direction}</span></div>
              {x.mechanism && <div className="tiny muted" style={{ marginTop: 4 }}>理论本身：{x.mechanism}</div>}
              {x.premise && <div className="tiny muted" style={{ marginTop: 2 }}>前提是否满足：{x.premise}</div>}
              <div className="small" style={{ marginTop: 4 }}>{x.application}</div>
              {x.implication && <div className="small" style={{ marginTop: 4 }}><b>意味着：</b>{x.implication}</div>}
              <div className="row gap-4 wrap" style={{ marginTop: 4 }}>{x.uses.map((u) => <span key={u} className="badge badge-outline" title={facts.get(u)?.truth}>{u}</span>)}</div>
              {x.flagged && <div className="tiny" style={{ marginTop: 4, color: 'var(--amber, #c58a00)' }}>{x.flagged}</div>}
            </div>
          ))}</div>
          {fp.crossLinks && fp.crossLinks.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div className="small strong">理论之间的冲突与叠加</div>
              <ul className="tight small" style={{ marginTop: 4 }}>{fp.crossLinks.map((c, i) => <li key={i}><span className={`badge ${c.kind === '冲突' ? 'badge-red' : 'badge-green'}`}>{c.kind}</span> <span className="faint">{c.lenses.join(' · ')}</span> {c.explanation}{c.resolution ? <div className="muted">{c.resolution}</div> : null}</li>)}</ul>
            </div>
          )}
        </section>
      )}

      {/* 本质拆解: layer by layer down to the one mechanism, with the facts and lenses chained together. */}
      {fp.essence && (
        <section className="card card-pad">
          <h3 className="sec-h"><Microscope size={16} />本质拆解</h3>
          {fp.essence.surface && <p className="small muted" style={{ margin: '2px 0 8px' }}>表面问题：{fp.essence.surface}</p>}
          <ol className="fp-chain">{fp.essence.layers.map((x, i) => (
            <li key={i}>
              {x.why && <div className="small strong">{x.why}</div>}
              <div className="small" style={{ marginTop: 2 }}>{x.answer}</div>
              {x.uses.length > 0 && <div className="row gap-4 wrap" style={{ marginTop: 4 }}>{x.uses.map((u) => <span key={u} className="badge badge-outline" title={facts.get(u)?.truth ?? lensById.get(u)?.theory}>{u}</span>)}</div>}
            </li>
          ))}</ol>
          {fp.essence.chain.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div className="small strong">传导链：理论怎样环环相扣</div>
              <ol className="tight small" style={{ marginTop: 4 }}>{fp.essence.chain.map((c, i) => (
                <li key={i}><span className="badge badge-outline" title={facts.get(c.from)?.truth ?? lensById.get(c.from)?.theory}>{lensById.get(c.from) ? `${c.from} ${lensById.get(c.from)!.theory}` : c.from}</span> → <span className="badge badge-outline" title={facts.get(c.to)?.truth ?? lensById.get(c.to)?.theory}>{lensById.get(c.to) ? `${c.to} ${lensById.get(c.to)!.theory}` : c.to}</span> <span className="muted">{c.how}</span></li>
              ))}</ol>
            </div>
          )}
          <div className="digest-item" style={{ marginTop: 10 }}>
            <div className="small strong">本质：{fp.essence.core}</div>
            {fp.essence.coreWhy && <div className="small muted" style={{ marginTop: 2 }}>{fp.essence.coreWhy}</div>}
            {fp.essence.flagged && <div className="tiny" style={{ marginTop: 4, color: 'var(--amber, #c58a00)' }}>{fp.essence.flagged}</div>}
          </div>
        </section>
      )}

      {fp.rebuild.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><GitBranch size={16} />从零推一遍</h3>
          <ol className="fp-chain">{fp.rebuild.map((s, i) => (
            <li key={i}>
              <div className="small strong">{s.step}</div>
              <div className="small muted" style={{ marginTop: 2 }}>{s.reasoning}</div>
              <div className="row gap-4 wrap" style={{ marginTop: 4 }}>{s.uses.length ? s.uses.map((u) => <span key={u} className="badge badge-outline" title={facts.get(u)?.truth}>{u}</span>) : <span className="tiny" style={{ color: 'var(--amber, #c58a00)' }}>这一步没有引用基本事实，看作推测</span>}</div>
            </li>
          ))}</ol>
        </section>
      )}

      {/* 利弊账本: every point names the lens or fact it rests on. */}
      {fp.ledger && fp.ledger.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><Scale size={16} />利弊账本</h3>
          <div className="two-paths">{fp.ledger.map((o, i) => (
            <div key={i} className="two-path">
              <div className="small strong">{o.option}</div>
              {o.pros.length > 0 && <div className="small" style={{ marginTop: 6 }}><b>利</b><ul className="tight">{o.pros.map((p, j) => <li key={j}>{p.point} <span className="tiny faint">{p.cites.join('、')}</span></li>)}</ul></div>}
              {o.cons.length > 0 && <div className="small" style={{ marginTop: 4 }}><b>弊</b><ul className="tight">{o.cons.map((p, j) => <li key={j}>{p.point} <span className="tiny faint">{p.cites.join('、')}</span></li>)}</ul></div>}
              {o.netView && <div className="small" style={{ marginTop: 6 }}><b>权衡：</b>{o.netView}</div>}
            </div>
          ))}</div>
        </section>
      )}

      {fp.effects && fp.effects.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><Waves size={16} />往后看两步</h3>
          <ul className="tight small">{fp.effects.map((e, i) => <li key={i}><span className="badge">{e.order === 3 ? '三阶' : '二阶'}</span>{e.horizon ? <span className="tiny faint"> {e.horizon}</span> : null} {e.effect} <span className="tiny faint">{e.via.join('、')}</span></li>)}</ul>
        </section>
      )}

      {fp.estimate && (
        <section className="card card-pad">
          <h3 className="sec-h"><Calculator size={16} />自下而上估算：{fp.estimate.question}</h3>
          <p className="small mono" style={{ margin: '4px 0 8px' }}>{fp.estimate.formula}</p>
          <ul className="tight small">{fp.estimate.inputs.map((x, i) => <li key={i}>{x.name} = <b>{x.value}</b><span className="tiny faint">（{x.source}）</span></li>)}</ul>
          <p className="small" style={{ marginTop: 6 }}><b>结果：</b>{fp.estimate.result}</p>
          {fp.estimate.sensitivity && <p className="small muted"><b>最敏感的输入：</b>{fp.estimate.sensitivity}</p>}
        </section>
      )}

      <div className="digest-grid">
        {fp.nonConsensus.length > 0 && (
          <section className="card card-pad">
            <h3 className="sec-h"><Lightbulb size={16} />常规思路漏掉的路</h3>
            {fp.nonConsensus.map((n, i) => <div key={i} className="digest-item"><div className="small strong">{n.option}</div><div className="small muted">{n.why}</div><div className="tiny" style={{ color: 'var(--red)' }}>风险：{n.risk}</div></div>)}
          </section>
        )}
        {fp.leverage.length > 0 && (
          <section className="card card-pad">
            <h3 className="sec-h"><CheckCircle2 size={16} />最大的杠杆</h3>
            {fp.leverage.map((l, i) => <div key={i} className="digest-item"><div className="small strong">{l.lever}</div><div className="small muted">{l.effect}</div></div>)}
          </section>
        )}
      </div>

      {/* 回到需求: after the essence, the original request answered in its own terms. */}
      {fp.backToNeed && (
        <section className="card card-pad">
          <h3 className="sec-h"><Milestone size={16} />回到你的需求</h3>
          {fp.backToNeed.need && <p className="small muted" style={{ margin: '2px 0 6px' }}>你真正要的：{fp.backToNeed.need}</p>}
          <p className="small strong" style={{ margin: '0 0 6px' }}>{fp.backToNeed.answer}</p>
          {fp.backToNeed.why && <p className="small" style={{ margin: '0 0 6px' }}><b>为什么：</b>{fp.backToNeed.why}</p>}
          {fp.backToNeed.plan.length > 0 && <ol className="tight small">{fp.backToNeed.plan.map((p, i) => <li key={i}>{p.when && <span className="badge">{p.when}</span>} {p.action}{p.check && <div className="tiny faint">看：{p.check}</div>}</li>)}</ol>}
          {fp.backToNeed.notFor && <p className="tiny muted" style={{ marginTop: 6 }}>不适用的情况：{fp.backToNeed.notFor}</p>}
        </section>
      )}

      {(fp.review.unknowns.length > 0 || fp.review.issues.length > 0) && (
        <section className="card card-pad">
          <h3 className="sec-h"><SearchCheck size={16} />审查：还缺什么、哪里可能错</h3>
          {fp.review.unknowns.length > 0 && <><div className="label">结论最依赖的未知</div>{fp.review.unknowns.map((u, i) => <div key={i} className="digest-item"><div className="small strong">{u.question}</div><div className="small muted">怎么查：{u.howToFind}</div><div className="tiny faint">查到不同结果时：{u.wouldChange}</div></div>)}</>}
          {fp.review.issues.length > 0 && <><div className="label" style={{ marginTop: 10 }}>审查指出的问题</div><ul className="tight small">{fp.review.issues.map((x, i) => <li key={i}><b>{x.target}</b>：{x.problem}<span className="muted">（{x.fix}）</span></li>)}</ul></>}
        </section>
      )}
      <p className="tiny faint">分析于 {new Date(fp.at).toLocaleString('zh-CN', { hour12: false })}。基本事实标「待核实」、基本量标「估算」或「未知」的地方，用之前请自己核实。</p>
    </div>
  );
}

/** The conclusion as a 判断簿 entry: the critic's confidence, the bedrock facts as basis, the unknowns as what would change it. */
function SaveConclusion({ fp, mapId }: { fp: FirstPrinciples; mapId?: string }) {
  const ui = useUi();
  const [saved, setSaved] = useState(false);
  const save = async () => {
    try {
      await api('/beliefs', { body: {
        statement: (fp.review.verdict || fp.conclusion).slice(0, 500),
        basis: fp.fundamentals.filter((f) => !f.flagged).slice(0, 5).map((f) => `${f.id} ${f.truth}`).join('；').slice(0, 2000),
        confidence: fp.review.confidence,
        conditions: (premortemConditions(fp.premortem) || fp.review.unknowns.map((u) => `${u.question}：${u.wouldChange}`).join('；')).slice(0, 1000),
        recheckOn: addDays(localDate(), 30), source: 'first_principles', mapId: mapId ?? null, sourceRef: { topic: fp.topic.slice(0, 200), at: fp.at },
      } });
      await invalidate('/beliefs', '/dashboard');
      setSaved(true);
      ui.toast('已存进判断簿，30 天后提醒你复查', 'success');
    } catch (e) { ui.error(e); }
  };
  return <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={save} disabled={saved}>{saved ? <><Check size={14} />已存进判断簿</> : <><BookmarkPlus size={14} />存进判断簿，到期复查</>}</button>;
}

/** The step the analysis ends on, with a way to put it on today's list so the conclusion becomes an action. */
function FirstStep({ fp, mapId }: { fp: FirstPrinciples; mapId?: string }) {
  const ui = useUi();
  const [added, setAdded] = useState(false);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      await api('/tasks', { body: { title: firstStepTitle(fp.firstStep), notes: `来自第一性原理分析「${fp.topic.slice(0, 80)}」：${fp.firstStep}`.slice(0, 2000), dueDate: localDate(), mapId: mapId ?? null } });
      await invalidate('/tasks', '/dashboard');
      setAdded(true);
      ui.toast('已加到今天的待办', 'success');
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="callout fp-first"><Footprints size={16} /><div className="grow"><b>先做这一步：</b>{fp.firstStep}</div>
      <button className="btn btn-sm" onClick={add} disabled={busy || added} style={{ flexShrink: 0 }}>{added ? <><Check size={14} />已加到今天</> : busy ? <Spinner /> : <><ListPlus size={14} />加到今天的待办</>}</button>
    </div>
  );
}

/**
 * The section as used on a page: run (or re-run) the analysis, follow its progress, then show it. `start` posts the
 * request for this page's subject; `onRefresh` reloads the page data while a run is in progress.
 */
export function FirstPrinciplesSection({ state, start, onRefresh, intro, mapId }: { state?: FirstPrinciplesState; mapId?: string; start: (model: ModelRef | null) => Promise<unknown>; onRefresh: () => void; intro: string }) {
  const ui = useUi();
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState(false);
  const running = state?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(onRefresh, 3000);
    return () => clearInterval(timer);
  }, [running, onRefresh]);
  const run = async () => {
    setBusy(true);
    try { await start(model); onRefresh(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const shown = state?.status === 'done' ? state : state && 'previous' in state ? state.previous ?? null : null;
  const controls = (
    <div className="row between wrap gap-8" style={{ marginBottom: 12 }}>
      <ModelChip value={model} onChange={setModel} feature="maps" />
      <button className="btn btn-sm" onClick={run} disabled={busy || running}>{busy || running ? <Spinner /> : <RefreshCw size={14} />}{shown ? '重新分析' : '开始第一性原理分析'}</button>
    </div>
  );
  return (
    <div className="narrow-col" style={{ maxWidth: 980 }}>
      {running && <div className="gen-banner"><Spinner /><div className="grow"><div className="small strong">正在做第一性原理分析：{(state as { stage?: string }).stage ?? '准备'}…</div><div className="tiny muted">拆解、重建、审查三步，通常 1-3 分钟。</div></div></div>}
      {state?.status === 'failed' && <div className="risk-box"><TriangleAlert size={14} /><div className="small"><b>这次分析没有完成：</b>{state.error ?? '未知原因'}。可以换一个模型重试。</div></div>}
      {shown ? <>{controls}<FirstPrinciplesView fp={shown} mapId={mapId} /></> : !running && (
        <Empty icon={<Atom />} title="还没有第一性原理分析" action={controls}>{intro}</Empty>
      )}
    </div>
  );
}

/** Starts a map's analysis. */
export const startMapFirstPrinciples = (mapId: string) => (model: ModelRef | null) => api(`/maps/${mapId}/first-principles`, { body: { model } });
