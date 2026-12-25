'use client';
import { optionLawFlags, type LawOption } from '@/lib/option-laws';
import { noBackedUpside, payoffTable, testsFirst, type PayoffOption } from '@/lib/asymmetry';
import { AlertTriangle, CalendarClock, CheckSquare, ExternalLink, HelpCircle, ListChecks, MessagesSquare, SearchCheck, ShieldAlert, Sparkles, Star, TriangleAlert, Undo2, UserRound, Wallet } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { CheckButton, Empty, Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import type { MapDetail, ModelRef, RealityReport } from '@/lib/types';
import type { MapApi } from './use-map';

export interface NeedAtlas {
  intent?: 'learn' | 'decide' | 'plan' | 'solve';
  situationQuestions?: string[];
  criteria?: { name: string; weight: number; why: string }[];
  options?: { name: string; summary: string; pros: string[]; cons: string[]; cost: string; bestFor: string; reversibility?: string; trend?: LawOption['trend']; crowding?: LawOption['crowding']; accrues?: string; mainstream?: boolean; payoff?: PayoffOption['payoff']; scores: { criterion: string; score: number; note?: string }[] }[];
  steps?: { title: string; detail: string; when: string }[];
  costs?: { item: string; range: string; note?: string }[];
  risks?: { risk: string; mitigation: string }[];
  resources?: { title: string; url?: string; kind: string }[];
  faq?: { q: string; a: string }[];
  redFlags?: string[];
  sources?: { title: string; url: string; date?: string }[];
  prerequisites?: { item: string; detail: string }[];
  timeline?: { when: string; what: string }[];
  askWho?: { who: string; ask: string[] }[];
  personal?: { answers: Record<string, string>; summary: string; recommended: string; at: string };
  stepsDone?: number[];
}

export const intentLabel: Record<string, string> = { learn: '学习领域', decide: '做选择', plan: '达成目标', solve: '解决问题' };

/**
 * Weighted 1-5 total per option, whether the scores are complete enough to compare, and the best index (-1 when not
 * comparable). Shared by the matrix and the overview digest so both say the same thing.
 */
export function optionTotals(atlas: NeedAtlas) {
  const criteria = atlas.criteria ?? [];
  const options = atlas.options ?? [];
  const weightSum = criteria.reduce((s, c) => s + c.weight, 0) || 1;
  const totals = options.map((o) => Math.round((criteria.reduce((s, c) => s + c.weight * (o.scores.find((x) => x.criterion === c.name)?.score ?? 0), 0) / weightSum) * 10) / 10);
  const comparable = criteria.length > 0 && criteria.some((c) => Number.isFinite(c.weight) && c.weight > 0) && options.every((o) => criteria.every((c) => Number.isFinite(o.scores.find((s) => s.criterion === c.name)?.score)));
  return { totals, comparable, best: comparable && totals.length ? totals.indexOf(Math.max(...totals)) : -1 };
}

/** Weighted 1-5 scores; sequential shading in one hue shows magnitude, numbers carry the value. */
export function DecisionMatrix({ atlas }: { atlas: NeedAtlas }) {
  const criteria = atlas.criteria ?? [];
  const options = atlas.options ?? [];
  const { totals, comparable, best } = useMemo(() => optionTotals(atlas), [atlas]);
  const recommended = atlas.personal?.recommended;
  if (!options.length) return <Empty icon={<Star />} title="没有可比较的方案" />;
  return (
    <div className="col gap-16">
      <div className="card matrix-wrap">
        <table className="matrix">
          <thead>
            <tr><th>评估维度</th><th className="w">权重</th>{options.map((o, i) => <th key={o.name}>{o.name}{(recommended ? recommended === o.name : i === best) && <span className="badge badge-accent" style={{ marginLeft: 6 }}>{recommended ? '推荐给你' : '综合最高'}</span>}</th>)}</tr>
          </thead>
          <tbody>
            {criteria.map((c) => (
              <tr key={c.name}>
                <td><div className="small strong">{c.name}</div><div className="tiny faint">{c.why}</div></td>
                <td className="w"><span className="weight">{'●'.repeat(c.weight)}<span className="faint">{'●'.repeat(5 - c.weight)}</span></span></td>
                {options.map((o) => {
                  const s = o.scores.find((x) => x.criterion === c.name);
                  return <td key={o.name} title={s?.note}><span className={`score-cell s${s?.score ?? 0}`}>{s?.score ?? '—'}</span>{s?.note && <div className="tiny faint cell-note">{s.note}</div>}</td>;
                })}
              </tr>
            ))}
            <tr className="total"><td>加权得分</td><td className="w" />{totals.map((t, i) => <td key={i}><b>{comparable ? t : '待评估'}</b>{comparable && <span className="faint"> / 5</span>}</td>)}</tr>
          </tbody>
        </table>
      </div>
      <OptionLawNotes options={options} top={recommended ?? (best >= 0 ? options[best]?.name : null)} />
      <PayoffTable options={options} />
      <div className="option-grid">
        {options.map((o) => (
          <section key={o.name} className={`card card-pad option${recommended === o.name ? ' recommended' : ''}`}>
            {/* The cost used to share the title's row as a no-wrap badge, squeezing the title to two characters a line. */}
            <h3 className="option-title">{o.name}</h3>
            {o.cost && <div className="option-cost tiny"><Wallet size={13} /><span>{o.cost}</span></div>}
            <p className="small muted" style={{ marginTop: 6 }}>{o.summary}</p>
            <div className="pc">
              <div><div className="label" style={{ color: 'var(--green)' }}>优点</div><ul className="tight small">{o.pros.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
              <div><div className="label" style={{ color: 'var(--red)' }}>缺点</div><ul className="tight small">{o.cons.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
            </div>
            {o.bestFor && <div className="tiny muted" style={{ marginTop: 8 }}><b>适合：</b>{o.bestFor}</div>}
            {o.reversibility && <div className="tiny muted" style={{ marginTop: 4 }}><b>退路：</b>{o.reversibility}</div>}
            <OptionLawChips o={o} />
          </section>
        ))}
      </div>
    </div>
  );
}

export function Checklist({ detail, atlas, api: mapApi }: { detail: MapDetail; atlas: NeedAtlas; api: MapApi }) {
  const ui = useUi();
  const steps = atlas.steps ?? [];
  const done = new Set(atlas.stepsDone ?? []);
  const toggle = (i: number) => {
    const next = new Set(done);
    if (next.has(i)) next.delete(i); else next.add(i);
    void mapApi.patchMap({ meta: { atlas: { ...detail.map.meta.atlas, stepsDone: [...next] } } });
  };
  const toTasks = async (indexes: number[]) => {
    try {
      await api(`/maps/${detail.map.id}/actions`, { body: { items: indexes.map((i, n) => ({ title: steps[i].title, reason: `${steps[i].detail}${steps[i].when ? `（${steps[i].when}）` : ''}`, dueInDays: n * 3 })) } });
      await invalidate('/tasks', '/dashboard');
      ui.toast(`已加入 ${indexes.length} 个待办`, 'success');
    } catch (e) { ui.error(e); }
  };
  if (!steps.length) return <Empty icon={<CheckSquare />} title="没有行动清单" />;
  const pending = steps.map((_, i) => i).filter((i) => !done.has(i));
  return (
    <div className="narrow-col">
      <div className="row between wrap gap-12" style={{ marginBottom: 12 }}>
        <span className="small muted">已完成 {done.size} / {steps.length} 步</span>
        <button className="btn btn-sm" disabled={!pending.length} onClick={() => toTasks(pending.slice(0, 5))}><CheckSquare />把接下来 {Math.min(5, pending.length)} 步加入待办</button>
      </div>
      <div className="card">
        {steps.map((s, i) => (
          <div key={i} className={`check-step${done.has(i) ? ' done' : ''}`}>
            <CheckButton checked={done.has(i)} onChange={() => toggle(i)} />
            <div className="grow">
              <div className="row gap-8"><span className="step-n">{i + 1}</span><span className={`strong small${done.has(i) ? ' done-text' : ''}`}>{s.title}</span>{s.when && <span className="badge">{s.when}</span>}</div>
              <div className="small muted" style={{ marginTop: 3 }}>{s.detail}</div>
            </div>
            <button className="btn btn-ghost btn-icon btn-sm" title="加入待办" onClick={() => toTasks([i])}><CheckSquare /></button>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Facts to know before acting. Besides what the map generated (red flags, costs, pitfalls, FAQ, channels), it gathers
 * the decision-critical parts of the research that used to sit only in other tabs: what is still unverified, how bad
 * a worse-than-average result is, and each option's cost and way back (2026-11-13: users found 须知 thin).
 */
export function Essentials({ atlas, reality }: { atlas: NeedAtlas; reality?: RealityReport }) {
  const [open, setOpen] = useState<number | null>(0);
  const adj = reality?.adjudication;
  const toVerify = [
    ...(adj?.claims ?? []).filter((c) => c.status !== 'confirmed').map((c) => ({ text: c.claim, note: c.finding || (c.counterEvidence && c.counterEvidence !== '未找到' ? `反面证据：${c.counterEvidence}` : '没有找到能直接证实它的数据') })),
    ...(adj?.opportunities ?? []).filter((o) => o.support !== '直接证明').map((o) => ({ text: o.point, note: `推测，需核实：${o.condition}` })),
  ].slice(0, 6);
  const optionCosts = (atlas.options ?? []).filter((o) => o.cost || o.reversibility);
  return (
    <div className="essentials">
      <div className="col gap-16">
        {atlas.redFlags?.length ? (
          <section className="card card-pad redflag"><h3 className="sec-h"><ShieldAlert size={16} />这些情况要找专业人士</h3><ul className="tight small">{atlas.redFlags.map((r, i) => <li key={i}>{r}</li>)}</ul></section>
        ) : null}
        {atlas.prerequisites?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><ListChecks size={16} />开始之前要具备的条件</h3>
            <div className="col gap-10">{atlas.prerequisites.map((p, i) => <div key={i}><div className="small strong">{p.item}</div><div className="small muted">{p.detail}</div></div>)}</div>
          </section>
        ) : null}
        {toVerify.length ? (
          <section className="card card-pad"><h3 className="sec-h"><SearchCheck size={16} />做决定前先核实</h3>
            <p className="tiny muted" style={{ marginBottom: 8 }}>调研里还没被证实的说法和推测出来的机会。它们如果不成立，结论会变，先自己查清楚。</p>
            <div className="col gap-10">{toVerify.map((v, i) => <div key={i}><div className="small strong">{v.text}</div><div className="tiny muted">{v.note}</div></div>)}</div>
          </section>
        ) : null}
        {optionCosts.length ? (
          <section className="card card-pad"><h3 className="sec-h"><Undo2 size={16} />每个方案的代价和退路</h3>
            <div className="col gap-10">{optionCosts.map((o) => (
              <div key={o.name} className="digest-item">
                <div className="small strong">{o.name}</div>
                {o.cost && <div className="small"><span className="muted">投入：</span>{o.cost}</div>}
                {o.reversibility && <div className="small"><span className="muted">能否回头：</span>{o.reversibility}</div>}
                {o.bestFor && <div className="tiny muted">适合：{o.bestFor}</div>}
              </div>
            ))}</div>
          </section>
        ) : null}
        {atlas.costs?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><Wallet size={16} />费用</h3>
            <table className="table"><tbody>{atlas.costs.map((c, i) => <tr key={i}><td className="small">{c.item}</td><td className="small strong" style={{ whiteSpace: 'normal' }}>{c.range}</td><td className="tiny faint" style={{ whiteSpace: 'normal' }}>{c.note}</td></tr>)}</tbody></table>
          </section>
        ) : null}
        {atlas.risks?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><AlertTriangle size={16} />常见的坑</h3>
            <div className="col gap-10">{atlas.risks.map((r, i) => <div key={i} className="myth"><div className="small"><span className="badge badge-red">风险</span> {r.risk}</div><div className="small"><span className="badge badge-green">应对</span> {r.mitigation}</div></div>)}</div>
          </section>
        ) : null}
      </div>
      <div className="col gap-16">
        {atlas.timeline?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><CalendarClock size={16} />关键时间节点</h3>
            <div className="history">{atlas.timeline.map((t, i) => <div key={i} className="h-item"><span className="h-when">{t.when}</span><span className="small">{t.what}</span></div>)}</div>
            <p className="tiny faint" style={{ marginTop: 8 }}>每年的具体日期以官方当年公告为准。</p>
          </section>
        ) : null}
        {atlas.askWho?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><MessagesSquare size={16} />去问谁，问什么</h3>
            <div className="col gap-12">{atlas.askWho.map((a, i) => <div key={i}><div className="small strong">{a.who}</div><ul className="tight small ask-list">{a.ask.map((q, j) => <li key={j}>{q}</li>)}</ul></div>)}</div>
          </section>
        ) : null}
        {adj && (adj.worstCase || adj.baseRate) ? (
          <section className="card card-pad"><h3 className="sec-h"><TriangleAlert size={16} />按较坏情况做打算</h3>
            {adj.baseRate && <p className="small"><span className="muted">同类整体结果：</span>{adj.baseRate.referenceClass}：<b>{adj.baseRate.rate}</b><span className="tiny faint">（{adj.baseRate.source}）</span></p>}
            {adj.worstCase && <p className="small" style={{ marginTop: 6 }}><span className="muted">结果比一般人差时：</span>{adj.worstCase}</p>}
            <p className="tiny faint" style={{ marginTop: 8 }}>先确认自己承受得起较坏的结果，再看一般情况；不要用成功者的结果代表自己会得到的结果。</p>
          </section>
        ) : null}
        {atlas.faq?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><HelpCircle size={16} />常见问题</h3>
            {atlas.faq.map((f, i) => (
              <div key={i} className="faq"><button className="faq-q" onClick={() => setOpen(open === i ? null : i)}>{f.q}<span className="faint">{open === i ? '−' : '+'}</span></button>{open === i && <div className="small muted faq-a">{f.a}</div>}</div>
            ))}
          </section>
        ) : null}
        {atlas.resources?.length ? (
          <section className="card card-pad"><h3 className="sec-h"><ExternalLink size={16} />权威渠道与工具</h3>
            <div className="col gap-6">{atlas.resources.map((r, i) => <div key={i} className="resource"><span className="badge">{r.kind}</span>{r.url ? <a href={r.url} target="_blank" rel="noreferrer" className="grow truncate">{r.title}</a> : <span className="grow">{r.title}</span>}</div>)}</div>
          </section>
        ) : null}
        {atlas.sources?.length ? (
          <section className="card card-pad"><h3 className="sec-h">参考来源</h3>
            <ol className="tight small">{atlas.sources.map((s, i) => <li key={i}><a className="link" href={s.url} target="_blank" rel="noreferrer">{s.title}</a>{s.date && <span className="tiny faint"> · {s.date}</span>}</li>)}</ol>
            <p className="tiny faint" style={{ marginTop: 8 }}>政策、价格和条款会变化，做决定前请以官方最新信息为准。</p>
          </section>
        ) : null}
      </div>
    </div>
  );
}

/** Asks the questions that change the advice, then re-tailors options and steps. */
export function SituationCard({ detail, atlas, onUpdated }: { detail: MapDetail; atlas: NeedAtlas; onUpdated: () => void }) {
  const ui = useUi();
  const [answers, setAnswers] = useState<Record<string, string>>(atlas.personal?.answers ?? {});
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState<ModelRef | null>(null);
  const [editing, setEditing] = useState(!atlas.personal);
  useEffect(() => { setAnswers(atlas.personal?.answers ?? {}); }, [atlas.personal]);
  if (!atlas.situationQuestions?.length) return null;
  const submit = async () => {
    setBusy(true);
    try { await api(`/maps/${detail.map.id}/personalize`, { body: { answers, model } }); onUpdated(); setEditing(false); ui.toast('已按你的情况重新调整方案', 'success'); }
    catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <section className="card card-pad situation">
      <h3 className="sec-h"><UserRound size={16} />{atlas.personal && !editing ? '按你的情况' : '先说说你的情况'}</h3>
      {atlas.personal && !editing ? (
        <>
          {atlas.personal.recommended && <div className="callout" style={{ marginBottom: 10 }}>推荐：{atlas.personal.recommended}</div>}
          <Markdown>{atlas.personal.summary}</Markdown>
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => setEditing(true)}>修改我的情况</button>
        </>
      ) : (
        <>
          <p className="small muted" style={{ marginBottom: 10 }}>这些信息会显著改变建议。回答后，方案打分、推荐和行动清单会按你的情况重新调整。</p>
          <div className="col gap-10">
            {atlas.situationQuestions.map((q) => (
              <label key={q} className="field"><span className="label">{q}</span><input className="input" value={answers[q] ?? ''} onChange={(e) => setAnswers({ ...answers, [q]: e.target.value })} /></label>
            ))}
          </div>
          <div className="row between" style={{ marginTop: 12 }}>
            <ModelChip value={model} onChange={setModel} feature="maps" />
            <button className="btn btn-primary btn-sm" onClick={submit} disabled={busy || !Object.values(answers).some((a) => a?.trim())}>{busy ? <><Spinner />调整中…</> : <><Sparkles />按我的情况调整</>}</button>
          </div>
        </>
      )}
    </section>
  );
}

const trendTone: Record<string, string> = { 增长: 'badge-green', 平稳: '', 萎缩: 'badge-red', 不确定: 'badge-amber' };
const crowdTone: Record<string, string> = { 拥挤: 'badge-red', 一般: '', 空白: 'badge-green' };

/** Trend, crowding, what it builds up and whether it is the default path, as stated by the map. */
export function OptionLawChips({ o }: { o: LawOption }) {
  if (!o.trend && !o.crowding && o.accrues === undefined && o.mainstream === undefined) return null;
  return (
    <div className="option-laws">
      {o.trend && <div className="tiny"><span className={`badge ${trendTone[o.trend.direction] ?? ''}`}>趋势{o.trend.direction}</span> <span className="muted">{o.trend.why}</span></div>}
      {o.crowding && <div className="tiny"><span className={`badge ${crowdTone[o.crowding.level] ?? ''}`}>竞争{o.crowding.level}</span> <span className="muted">{[o.crowding.figure, o.crowding.edge ? `差异点：${o.crowding.edge}` : '说不出差异点'].filter(Boolean).join('；')}</span></div>}
      {o.accrues !== undefined && <div className="tiny"><span className={`badge ${o.accrues.trim() ? 'badge-green' : 'badge-red'}`}>{o.accrues.trim() ? '有积累' : '纯消耗'}</span> <span className="muted">{o.accrues}</span></div>}
      {o.mainstream !== undefined && <div className="tiny"><span className="badge">{o.mainstream ? '主流路径' : '非主流路径'}</span></div>}
    </div>
  );
}

/** The 六律 warnings for this set of options, computed by code from the fields above. */
export function OptionLawNotes({ options, top }: { options: LawOption[]; top: string | null | undefined }) {
  const flags = optionLawFlags(options, top);
  if (!flags.length) return null;
  return (
    <section className="law-checks" aria-label="六律提示">
      <div className="small strong">按六条底线看这些方案：{flags.length} 处要注意</div>
      <ul>{flags.map((f, i) => <li key={i} className="small">{f.text}</li>)}</ul>
    </section>
  );
}

const yuan = (x: number | null) => (x === null ? '不清楚' : x >= 10000 ? `${Math.round(x / 1000) / 10} 万元` : `${Math.round(x)} 元`);

/** 收益结构: options by limited downside and large upside, then by crowding (lib/asymmetry.ts), not by overall score. */
export function PayoffTable({ options }: { options: PayoffOption[] }) {
  const rows = payoffTable(options);
  if (!rows) return null;
  // No option has an upside with a basis: ranking would be a column of zeros, so show the cheapest tests instead.
  if (noBackedUpside(rows)) return (
    <section className="card card-pad">
      <h3 className="sec-h">收益结构：还没有一个方案的上行有依据</h3>
      <p className="small muted">现在比不出哪个「下行有限、上行大」，先用最小验证拿到自己的数据，从最便宜的开始：</p>
      <ol className="tight small" style={{ marginTop: 6 }}>{testsFirst(rows).map((r) => <li key={r.name}><b>{r.name}</b>：{r.test}{r.testCost !== null && <span className="faint">（约 {yuan(r.testCost)}）</span>}{r.notes.filter((n) => n.startsWith('最大损失写成 0')).map((n, i) => <div key={i} className="tiny" style={{ color: 'var(--amber, #c58a00)' }}>{n}</div>)}</li>)}</ol>
    </section>
  );
  return (
    <section className="card card-pad">
      <h3 className="sec-h">收益结构：按「下行有限、上行大、竞争少」排序</h3>
      {/* Phones: six columns squeezed 「竞争」 to one character per line, so each option becomes a card (as in 决策计算). */}
      <div className="calc-list">{rows.map((r) => (
        <div key={r.name} className="calc-item">
          <div className="small strong">{r.name} <span className="badge">{r.ratio === null ? '无法比较' : r.ratio === Infinity ? '没有下行' : `上行 ÷ 损失 ${r.ratio} 倍`}</span></div>
          <div className="calc-kv tiny">
            <span>最大损失 <b>{yuan(r.maxLoss)}</b></span>
            <span>有依据的上行 <b>{r.upside ? yuan(r.upside) : '—'}</b></span>
            {r.crowd && <span>竞争{r.crowd}</span>}
          </div>
          {r.test && <div className="tiny muted" style={{ marginTop: 4 }}>最小验证：{r.test}{r.testCost !== null ? `（约 ${yuan(r.testCost)}）` : ''}</div>}
          {r.notes.map((n, i) => <div key={i} className="tiny" style={{ color: 'var(--amber, #c58a00)' }}>{n}</div>)}
        </div>
      ))}</div>
      <div className="table-wrap calc-table-wrap"><table className="wrap-table">
        <thead><tr><th>方案</th><th>最大损失</th><th>有依据的上行</th><th>上行 ÷ 损失</th><th>竞争</th><th>最小验证</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.name}>
            <td><b>{r.name}</b>{r.notes.map((n, i) => <div key={i} className="tiny" style={{ color: 'var(--amber, #c58a00)' }}>{n}</div>)}</td>
            <td>{yuan(r.maxLoss)}</td>
            <td>{r.upside ? yuan(r.upside) : '—'}</td>
            <td><b>{r.ratio === null ? '—' : r.ratio === Infinity ? '没有下行' : `${r.ratio} 倍`}</b></td>
            <td>{r.crowd || '—'}</td>
            <td className="small">{r.test || '—'}{r.testCost !== null && <div className="tiny faint">约 {yuan(r.testCost)}</div>}</td>
          </tr>
        ))}</tbody>
      </table></div>
      <p className="tiny faint">上行 ÷ 损失越大越值得试；没写依据的上行按 0 计，说不清最大损失的排在最后。先做最小验证，再决定要不要真的投入。</p>
    </section>
  );
}
