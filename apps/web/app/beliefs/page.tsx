'use client';
import { CalendarClock, GitBranch, Plus, Scale, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { TabList } from '@/components/tab-list';
import { Dialog } from '@/components/ui/dialog';
import { Empty, Skeleton, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { SuggestFlow } from '@/features/workflows/suggestions';
import { addDays, localDate } from '@/lib/format';

type Status = 'active' | 'confirmed' | 'refuted' | 'revised';
type Verdict = 'holds' | 'confirmed' | 'refuted' | 'revised';
interface Review { at: string; verdict: Verdict; outcome: string; revisedTo?: string; nextId?: string }
interface Belief {
  id: string; statement: string; basis: string; confidence: '高' | '中' | '低'; conditions: string; recheckOn: string | null;
  source: string; probability?: number | null; mapId: string | null; mapTitle: string | null; previousId: string | null; status: Status; reviews: Review[]; createdAt: string; due: boolean;
}
interface Calibration { confidence: '高' | '中' | '低'; settled: number; right: number; wrong: number; revised: number; hitRate: number | null }
interface Brier { n: number; score: number | null; bySource: { system: number | null; manual: number | null }; bins: { from: number; to: number; n: number; said: number | null; happened: number | null }[] }
interface List { items: Belief[]; calibration: Calibration[]; brier?: Brier; counts: { active: number; changed: number } }

const statusLabel: Record<Status, string> = { active: '进行中', confirmed: '被证实', refuted: '被推翻', revised: '已修正' };
const statusTone: Record<Status, string> = { active: '', confirmed: 'badge-green', refuted: 'badge-red', revised: 'badge-amber' };
const verdictLabel: Record<Verdict, string> = { holds: '目前仍成立', confirmed: '被现实证实', refuted: '被现实推翻', revised: '要修正' };
const sourceLabel: Record<string, string> = { manual: '手写', chat: '对话决策', first_principles: '第一性原理', map: '地图', brief: '日报', journal: '日记' };
const views = [
  { id: 'due', label: '该复查了', query: 'due=1' },
  { id: 'active', label: '进行中', query: 'status=active' },
  { id: 'changed', label: '改过主意', query: 'status=all' },
  { id: 'all', label: '全部', query: 'status=all' },
] as const;

/**
 * 判断簿: the judgments behind decisions, checked against reality on a date. Being wrong is kept, not deleted: refuted and
 * revised judgments are the record of changed minds, and the hit rate per stated confidence shows how well calibrated
 * 「高可信」 really is.
 */
function BeliefsInner() {
  const params = useSearchParams();
  const [view, setView] = useState<(typeof views)[number]['id']>(() => (views.some((v) => v.id === params.get('view')) ? params.get('view') as any : 'active'));
  const current = views.find((v) => v.id === view)!;
  const { data, isLoading, error, mutate } = useApi<List>(`/beliefs?${current.query}`);
  const items = (data?.items ?? []).filter((b) => view !== 'changed' || b.status === 'refuted' || b.status === 'revised');
  const [adding, setAdding] = useState(params.get('new') === '1');
  const [reviewing, setReviewing] = useState<Belief | null>(null);
  return (
    <div className="page">
      <div className="page-inner narrow-col" style={{ maxWidth: 900 }}>
        <div className="page-header">
          <div><h1>判断簿</h1><p>把做决定时依据的判断记下来，到期用现实复查。错了不删，改过的主意也留着，用来校准自己。</p></div>
          <button className="btn btn-primary" onClick={() => setAdding(true)}><Plus />记一条判断</button>
        </div>
        {data && <CalibrationCard calibration={data.calibration} changed={data.counts.changed} brier={data.brier} />}
        <SuggestFlow ids={['beliefs-recheck', 'beliefs-evidence', 'blindspot-scan']} />
        <TabList className="seg" style={{ margin: '16px 0 12px' }}>
          {views.map((v) => <button key={v.id} role="tab" aria-selected={view === v.id} className={`btn btn-sm${view === v.id ? ' btn-primary' : ' btn-ghost'}`} onClick={() => setView(v.id)}>{v.label}</button>)}
        </TabList>
        {isLoading && !data && <div className="col">{[0, 1, 2].map((i) => <Skeleton key={i} height={72} />)}</div>}
        {error && <div role="alert" className="card card-pad">判断簿加载失败。<button className="btn btn-sm" onClick={() => void mutate()}>重试</button></div>}
        {data && !items.length && <Empty icon={<Scale />} title={view === 'due' ? '没有到期要复查的判断' : view === 'changed' ? '还没有改过主意的记录' : '还没有判断'}>{view === 'active' || view === 'all' ? '在对话的决策回答下面可以一键存入，也可以在这里手写。' : null}</Empty>}
        <div className="col gap-12">{items.map((b) => <BeliefCard key={b.id} b={b} onReview={() => setReviewing(b)} />)}</div>
      </div>
      <AddDialog open={adding} onClose={() => setAdding(false)} />
      {reviewing && <ReviewDialog belief={reviewing} onClose={() => setReviewing(null)} />}
    </div>
  );
}

const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);

function CalibrationCard({ calibration, changed, brier }: { calibration: Calibration[]; changed: number; brier?: Brier }) {
  const settled = calibration.reduce((s, c) => s + c.settled, 0);
  return (
    <section className="card card-pad">
      <h3 className="sec-h"><Scale size={16} />我的判断准不准</h3>
      {!settled ? <p className="small muted">还没有复查出结论的判断。复查几条之后，这里会显示你说「高可信」时实际对了多少。</p> : (
        <div className="table-wrap"><table className="wrap-table">
          <thead><tr><th>当时的可信度</th><th>有结论的</th><th>对了</th><th>错了</th><th>修正</th><th>命中率</th></tr></thead>
          <tbody>{calibration.map((c) => <tr key={c.confidence}><td>{c.confidence}</td><td>{c.settled}</td><td>{c.right}</td><td>{c.wrong}</td><td>{c.revised}</td><td><b>{pct(c.hitRate)}</b></td></tr>)}</tbody>
        </table></div>
      )}
      {brier && brier.n > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="small"><b>带概率的判断：{brier.n} 条有结论，Brier 分数 {brier.score}</b><span className="muted">（0 最准，0.25 等于每次都说五五开）</span>{brier.bySource.system !== null && <span className="muted"> · 系统给的 {brier.bySource.system}</span>}{brier.bySource.manual !== null && <span className="muted"> · 自己写的 {brier.bySource.manual}</span>}</div>
          <div className="table-wrap"><table className="wrap-table" style={{ marginTop: 6 }}>
            <thead><tr><th>当时说的概率</th><th>条数</th><th>平均说</th><th>实际发生</th></tr></thead>
            <tbody>{brier.bins.map((b) => <tr key={b.from}><td>{b.from}%-{b.to}%</td><td>{b.n}</td><td>{b.said === null ? '—' : pct(b.said)}</td><td>{b.happened === null ? '—' : <b>{pct(b.happened)}</b>}</td></tr>)}</tbody>
          </table></div>
        </div>
      )}
      <p className="tiny faint" style={{ marginTop: 8 }}>改过主意 {changed} 次。命中率只算有结论的判断；「目前仍成立」不算结论。说「高」的命中率不比说「中」的高，说明可信度给得太随意。</p>
    </section>
  );
}

function BeliefCard({ b, onReview }: { b: Belief; onReview: () => void }) {
  const ui = useUi();
  const remove = async () => {
    if (!(await ui.confirm({ title: '删除这条判断？', message: '删除后不能撤销。被推翻的判断建议留着，它是改过主意的记录。', danger: true, confirmLabel: '删除' }))) return;
    try { await api(`/beliefs/${b.id}`, { method: 'DELETE' }); await invalidate('/beliefs', '/dashboard'); } catch (e) { ui.error(e); }
  };
  return (
    <section className={`card card-pad belief${b.due ? ' belief-due' : ''}`}>
      <div className="row between gap-8 wrap">
        <div className="row gap-6 wrap"><span className={`badge ${statusTone[b.status]}`}>{statusLabel[b.status]}</span><span className="badge">可信度{b.confidence}{b.probability != null ? ` · ${Math.round(b.probability * 100)}%` : ''}</span><span className="tiny faint">{sourceLabel[b.source] ?? b.source}{b.mapTitle ? ` · ${b.mapTitle}` : ''} · {b.createdAt.slice(0, 10)}</span></div>
        <div className="row gap-6">
          {b.status === 'active' && <button className={`btn btn-sm${b.due ? ' btn-primary' : ''}`} onClick={onReview}><CalendarClock size={14} />{b.due ? '该复查了' : '复查'}</button>}
          <button className="btn btn-sm btn-ghost btn-icon" aria-label="删除" onClick={remove}><Trash2 size={14} /></button>
        </div>
      </div>
      <p className="strong" style={{ marginTop: 8, lineHeight: 1.6 }}>{b.statement}</p>
      {b.basis && <div className="small muted" style={{ marginTop: 4 }}>依据：{b.basis}</div>}
      {b.conditions && <div className="small" style={{ marginTop: 4 }}><span className="muted">什么情况下该改主意：</span>{b.conditions}</div>}
      {!b.conditions && b.status === 'active' && <div className="small" style={{ marginTop: 4, color: 'var(--amber)' }}>没有写什么情况下该改主意：现在没有任何结果能说明它错了。复查时补上一条能用数字或日期检验的条件。</div>}
      {b.recheckOn && b.status === 'active' && <div className="tiny faint" style={{ marginTop: 4 }}>复查日期：{b.recheckOn}</div>}
      {b.previousId && <div className="tiny faint row gap-6" style={{ marginTop: 4 }}><GitBranch size={12} />由一条被修正的旧判断而来</div>}
      {b.reviews.length > 0 && (
        <ul className="tight small belief-reviews">{b.reviews.map((r, i) => <li key={i}><b>{r.at.slice(0, 10)} {verdictLabel[r.verdict]}</b>：{r.outcome}{r.revisedTo ? <span className="muted">（修正为「{r.revisedTo}」）</span> : null}</li>)}</ul>
      )}
    </section>
  );
}

function AddDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ui = useUi();
  const [form, setForm] = useState({ statement: '', basis: '', confidence: '中' as '高' | '中' | '低', conditions: '', probability: '', recheckOn: addDays(localDate(), 30) });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      const pct = Number(form.probability);
      const { probability: _p, ...rest } = form;
      await api('/beliefs', { body: { ...rest, recheckOn: form.recheckOn || null, ...(form.probability.trim() && Number.isFinite(pct) && pct > 0 && pct < 100 ? { probability: pct / 100 } : {}) } });
      await invalidate('/beliefs', '/dashboard');
      ui.toast('已记进判断簿', 'success');
      setForm({ statement: '', basis: '', confidence: '中', conditions: '', probability: '', recheckOn: addDays(localDate(), 30) });
      onClose();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} title="记一条判断" description="写成到期能用现实检验的样子：说清楚是什么、凭什么、什么情况下该改。"
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save} disabled={busy || !form.statement.trim()}>{busy ? <Spinner /> : null}保存</button></>}>
      <div className="col gap-12">
        <label className="field"><span className="label">判断</span><textarea className="input" rows={2} value={form.statement} onChange={set('statement')} placeholder="例如：半年内做出 3 个数据分析作品，投 60 份能拿到至少 3 个面试" /></label>
        <label className="field"><span className="label">依据</span><textarea className="input" rows={2} value={form.basis} onChange={set('basis')} placeholder="凭什么这么判断：数据、来源、自己的经历" /></label>
        <label className="field"><span className="label">什么情况下该改主意</span><textarea className="input" rows={2} value={form.conditions} onChange={set('conditions')} placeholder="什么指标、在什么期限、低于多少就说明错了" /></label>
        <div className="row gap-12 wrap">
          <label className="field"><span className="label">可信度</span><select className="input" value={form.confidence} onChange={set('confidence')}><option>高</option><option>中</option><option>低</option></select></label>
          <label className="field"><span className="label">发生的可能性（%，可不填）</span><input className="input" type="number" min={1} max={99} step={1} inputMode="numeric" value={form.probability} onChange={set('probability')} placeholder="例如 70" style={{ width: 120 }} /></label>
          <label className="field"><span className="label">复查日期</span><input className="input" type="date" value={form.recheckOn} onChange={set('recheckOn')} /></label>
        </div>
        <p className="tiny faint">填了可能性，有结论后才能算出你说 70% 的事实际发生了多少；日报找到相关证据时，也会算出采信后大约变成多少。</p>
      </div>
    </Dialog>
  );
}

function ReviewDialog({ belief, onClose }: { belief: Belief; onClose: () => void }) {
  const ui = useUi();
  const [verdict, setVerdict] = useState<Verdict>('holds');
  const [outcome, setOutcome] = useState('');
  const [revisedTo, setRevisedTo] = useState('');
  const [next, setNext] = useState(addDays(localDate(), 30));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api(`/beliefs/${belief.id}/review`, { body: { verdict, outcome, ...(verdict === 'revised' ? { revisedTo } : {}), ...(verdict === 'holds' || verdict === 'revised' ? { nextRecheckOn: next || null } : {}) } });
      await invalidate('/beliefs', '/dashboard');
      ui.toast(verdict === 'refuted' ? '记下了：这条判断被推翻。错了留着，下次同类判断会参考它。' : verdict === 'revised' ? '已修正，旧判断保留在「改过主意」里' : '已复查', 'success');
      onClose();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const ok = outcome.trim() && (verdict !== 'revised' || revisedTo.trim());
  return (
    <Dialog open onClose={onClose} title="用现实复查这条判断" description={belief.statement}
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save} disabled={busy || !ok}>{busy ? <Spinner /> : null}保存</button></>}>
      <div className="col gap-12">
        {belief.conditions && <div className="callout small"><b>当初定下的改判条件：</b>{belief.conditions}</div>}
        <div className="row gap-6 wrap" role="radiogroup" aria-label="结论">
          {(Object.keys(verdictLabel) as Verdict[]).map((v) => <button key={v} role="radio" aria-checked={verdict === v} className={`btn btn-sm${verdict === v ? ' btn-primary' : ''}`} onClick={() => setVerdict(v)}>{verdictLabel[v]}</button>)}
        </div>
        <label className="field"><span className="label">现实中实际发生了什么</span><textarea className="input" rows={3} value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="写事实和数字，不写感受，例如：投了 64 份，拿到 2 个面试" /></label>
        {verdict === 'revised' && <label className="field"><span className="label">修正后的判断</span><textarea className="input" rows={2} value={revisedTo} onChange={(e) => setRevisedTo(e.target.value)} /></label>}
        {(verdict === 'holds' || verdict === 'revised') && <label className="field"><span className="label">下次复查</span><input className="input" type="date" value={next} onChange={(e) => setNext(e.target.value)} /></label>}
      </div>
    </Dialog>
  );
}

export default function BeliefsPage() {
  return <Suspense><BeliefsInner /></Suspense>;
}
