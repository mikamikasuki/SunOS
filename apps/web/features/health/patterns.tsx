'use client';
import { Waypoints } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';

type Metric = 'sleep' | 'steps' | 'mood' | 'done';
interface Pair { x: Metric; y: Metric; lag: 0 | 1; n: number; state: 'insufficient' | 'none' | 'found'; rho: number | null; pAdjusted: number | null; high: number | null; low: number | null; split: number | null; mechanism: string }
interface Patterns { from: string; to: string; minDays: number; pairs: Pair[] }
interface ExperimentResult { state: 'running' | 'insufficient' | 'effective' | 'no_difference'; dayOf: number; kept: number; keptNeeded: number; baselineDays: number; during: number | null; before: number | null; change: number | null; p: number | null; caveat: string }
interface Experiment { id: string; x: Metric; y: Metric; lag: 0 | 1; target: number; start: string; days: number; result: ExperimentResult }

/** The target the experiment asks for: the level above which the relation was seen, rounded to something one can aim at. */
const targetOf = (p: Pair) => (p.split == null ? null : p.x === 'sleep' ? Math.ceil(p.split * 2) / 2 : p.x === 'steps' ? Math.max(1000, Math.round(p.split / 500) * 500) : Math.ceil(p.split));

/** Running and finished experiments with the verdict computed by code (server: thinking/experiments.ts). */
function Experiments({ items, onChange }: { items: Experiment[]; onChange: () => void }) {
  const ui = useUi();
  if (!items.length) return null;
  const remove = async (id: string) => { try { await api(`/health/experiments/${id}`, { method: 'DELETE' }); onChange(); } catch (e) { ui.error(e); } };
  const verdict: Record<ExperimentResult['state'], string> = { running: '进行中', insufficient: '数据不够，判断不了', effective: '有效', no_difference: '没看出差别' };
  return (
    <div className="col gap-10" style={{ marginTop: 10 }}>
      <div className="small strong">你的对照实验</div>
      {items.map((e) => {
        const r = e.result;
        return (
          <div key={e.id} className="digest-item">
            <div className="small"><span className={`badge ${r.state === 'effective' ? 'badge-green' : r.state === 'running' ? 'badge-blue' : ''}`}>{verdict[r.state]}</span> 每天{name[e.x]}不低于 {fmt(e.x, e.target)}，看{e.lag ? '当晚的' : ''}{name[e.y]}会不会变好</div>
            {r.state === 'running' && <div className="tiny muted" style={{ marginTop: 3 }}>第 {r.dayOf}/{e.days} 天，做到了 {r.kept} 天（至少要 {r.keptNeeded} 天）。每天照常记录{name[e.x]}和{name[e.y]}。</div>}
            {r.state === 'insufficient' && <div className="tiny muted" style={{ marginTop: 3 }}>做到 {r.kept} 天（至少要 {r.keptNeeded} 天），之前 4 周有 {r.baselineDays} 天的{name[e.y]}记录（至少要 10 天）。</div>}
            {(r.state === 'effective' || r.state === 'no_difference') && <div className="small" style={{ marginTop: 3 }}>做到的那些天{name[e.y]}平均 {fmt(e.y, r.during)}，之前 4 周平均 {fmt(e.y, r.before)}{r.change != null ? `，${r.change > 0 ? '高' : '低'}了 ${Math.abs(r.change)}` : ''}（p = {r.p}）。{r.state === 'effective' ? '在你身上，这个改变看起来确实有用。' : '这点差别可能只是正常波动，在你身上这个改变不一定有用。'}</div>}
            {(r.state === 'effective' || r.state === 'no_difference') && <div className="tiny faint" style={{ marginTop: 2 }}>{r.caveat}</div>}
            <button className="btn btn-ghost btn-sm" style={{ marginTop: 4 }} onClick={() => remove(e.id)}>{r.state === 'running' ? '停止' : '删除'}</button>
          </div>
        );
      })}
    </div>
  );
}

const name: Record<Metric, string> = { sleep: '睡眠时长', steps: '步数', mood: '心情', done: '完成的待办' };
const unit: Record<Metric, string> = { sleep: ' 小时', steps: ' 步', mood: ' 分', done: ' 件' };
const fmt = (m: Metric, v: number | null) => (v == null ? '—' : `${m === 'steps' ? Math.round(v).toLocaleString() : v}${unit[m]}`);
const when = (p: Pair) => (p.lag ? '当晚的' : '当天的');
// An experiment that would test the relation instead of assuming it causes anything.
const experimentText = (p: Pair) => p.x === 'sleep'
  ? `接下来 7 天固定睡到 ${p.split == null ? '' : Math.ceil(p.split * 2) / 2 + ' 小时'}以上，每天照常记录${name[p.y]}，再和之前比。`
  : `接下来 7 天每天走到 ${p.split == null ? '' : Math.round(p.split / 500) * 500 + ' 步'}以上，每天照常记录${name[p.y]}，再和之前比。`;

/** 你的规律: relations between the person's own records, computed by code (server: thinking/patterns.ts). */
function StartButton({ p, running, onDone }: { p: Pair; running: Experiment[]; onDone: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const target = targetOf(p);
  // A target nobody can keep (more than 12 hours of sleep, seen when two sleep records fall on one day) is not offered.
  const plausible = target != null && (p.x !== 'sleep' || (target >= 4 && target <= 11)) && (p.x !== 'steps' || target <= 30000);
  if (target == null || !plausible || running.some((e) => e.x === p.x && e.y === p.y && e.result.state === 'running')) return null;
  const start = async () => {
    setBusy(true);
    try { await api('/health/experiments', { body: { x: p.x, y: p.y, lag: p.lag, target, days: 7 } }); onDone(); ui.toast('开始了：7 天后自动对比结果', 'success'); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return <button className="btn btn-sm" style={{ marginTop: 6 }} disabled={busy} onClick={start}>{busy ? <Spinner /> : null}开始 7 天对照</button>;
}

export function PatternsCard() {
  const { data } = useApi<Patterns>('/patterns');
  const { data: ex } = useApi<{ items: Experiment[] }>('/health/experiments');
  const running = ex?.items ?? [];
  const refresh = () => { void invalidate('/health/experiments'); };
  if (!data) return null;
  const found = data.pairs.filter((p) => p.state === 'found');
  const none = data.pairs.filter((p) => p.state === 'none');
  const short = data.pairs.filter((p) => p.state === 'insufficient');
  // Nothing recorded at all on any pair: the card would only be instructions.
  if (!found.length && !none.length && short.every((p) => p.n === 0) && !running.length) return null;
  return (
    <section className="card card-pad" style={{ marginTop: 14 }}>
      <h3 className="sec-h"><Waypoints size={16} />你的规律</h3>
      <p className="tiny faint" style={{ marginBottom: 8 }}>用你自己 {data.from} 到 {data.to} 的记录算出来的，不是通用的健康建议。只检验事先定好的 {data.pairs.length} 组关系；这是相关，不代表因果，要靠你做一次对照来验证。</p>
      <div className="col gap-10">
        {found.map((p, i) => (
          <div key={i} className="digest-item">
            <div className="small strong">{name[p.x]}高于 {fmt(p.x, p.split)}的日子，{when(p)}{name[p.y]}平均 {fmt(p.y, p.high)}，其余日子 {fmt(p.y, p.low)}</div>
            <div className="tiny muted" style={{ marginTop: 3 }}>{p.n} 天的记录，相关系数 {p.rho}，校正后的 p = {p.pAdjusted}。可能的原因：{p.mechanism}。</div>
            <div className="small" style={{ marginTop: 3 }}>验证：{experimentText(p)}</div>
            <StartButton p={p} running={running} onDone={refresh} />
          </div>
        ))}
        {none.length > 0 && <div className="small muted">没有看到可靠关系：{none.map((p) => `${name[p.x]} → ${when(p)}${name[p.y]}（${p.n} 天）`).join('；')}。在你身上，这几组现在看不出规律，不必照着通用说法去调整。</div>}
        {short.length > 0 && <div className="small muted">记录还不够：{short.map((p) => `${name[p.x]}和${name[p.y]}同时有记录的只有 ${p.n} 天`).join('；')}。满 {data.minDays} 天后才检验。</div>}
      </div>
      <Experiments items={running} onChange={refresh} />
    </section>
  );
}
