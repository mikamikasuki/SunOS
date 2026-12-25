'use client';
import { Activity } from 'lucide-react';
import { useApi } from '@/lib/api';

type Metric = 'restingHr' | 'hrv' | 'sleep' | 'steps';
interface Deviation { metric: Metric; state: 'insufficient' | 'normal' | 'worse' | 'better'; baseline: number | null; recent: number | null; baselineDays: number; recentDays: number }
interface Weight { state: 'insufficient' | 'steady' | 'rising' | 'falling'; perWeek: number | null; measurements: number; from: number | null; to: number | null }
interface SleepDebt { state: 'insufficient' | 'none' | 'debt'; nights: number; target: number | null; average: number | null; debtHours: number | null; shortest: number | null; repayNights: number | null }
interface Protein { state: 'insufficient' | 'ok' | 'low'; days: number; target: number | null; average: number | null; daysMet: number | null; shortPerDay: number | null }
interface Signals { recentDays: number; baselineDays: number; minBaseline: number; deviations: Deviation[]; combined: 'strain' | null; weight: Weight; sleepDebt?: SleepDebt; protein?: Protein }

const name: Record<Metric, string> = { restingHr: '静息心率', hrv: '心率变异性', sleep: '睡眠', steps: '步数' };
const unit: Record<Metric, string> = { restingHr: '次/分', hrv: '毫秒', sleep: '小时', steps: '步' };
const show = (m: Metric, v: number | null) => (v == null ? '—' : `${m === 'steps' ? Math.round(v).toLocaleString() : v} ${unit[m]}`);
// What to do about an unfavourable change, one concrete step each.
const advice: Record<Metric, string> = {
  restingHr: '今天别安排高强度训练，早点睡；连续几天不回落或有不舒服，去看医生。',
  hrv: '身体恢复得不够：今天降低训练强度，减少咖啡因和酒。',
  sleep: '这几天比你平时睡得少：今晚把上床时间提前，先补回来再谈别的计划。',
  steps: '这几天比你平时动得少：今天加一次 20 分钟的步行。',
};

/** 身体信号: the last days against the person's own baseline (server: health/signals.ts). */
export function SignalsCard() {
  const { data } = useApi<Signals>('/health/signals');
  if (!data) return null;
  const known = data.deviations.filter((d) => d.state !== 'insufficient');
  const worse = known.filter((d) => d.state === 'worse'), better = known.filter((d) => d.state === 'better'), normal = known.filter((d) => d.state === 'normal');
  const short = data.deviations.filter((d) => d.state === 'insufficient' && (d.baselineDays > 0 || d.recentDays > 0));
  const w = data.weight;
  const debt = data.sleepDebt, protein = data.protein;
  const hasTargets = (debt && debt.state !== 'insufficient') || (protein && protein.state !== 'insufficient');
  if (!known.length && !short.length && w.state === 'insufficient' && !w.measurements && !hasTargets) return null;
  return (
    <section className="card card-pad" style={{ marginTop: 14 }}>
      <h3 className="sec-h"><Activity size={16} />身体信号</h3>
      <p className="tiny faint" style={{ marginBottom: 8 }}>拿最近 {data.recentDays} 天和你自己此前 {data.baselineDays} 天比，不和别人比。只在明显超出你平时的波动时才提示；这是变化的描述，不是诊断。</p>
      <div className="col gap-10">
        {data.combined === 'strain' && <div className="small" style={{ color: 'var(--red)' }}><strong>静息心率升高，同时心率变异性下降。</strong>这两样一起出现，常见于疲劳、压力大、睡眠不足或快要生病的时候。今天以恢复为主。</div>}
        {worse.map((d) => (
          <div key={d.metric} className="digest-item">
            <div className="small strong"><span className="badge badge-amber">偏离基线</span> {name[d.metric]}：最近 {show(d.metric, d.recent)}，你平时 {show(d.metric, d.baseline)}</div>
            <div className="small" style={{ marginTop: 3 }}>{advice[d.metric]}</div>
          </div>
        ))}
        {better.map((d) => <div key={d.metric} className="small"><span className="badge badge-green">好于平时</span> {name[d.metric]}：最近 {show(d.metric, d.recent)}，你平时 {show(d.metric, d.baseline)}</div>)}
        {normal.length > 0 && <div className="small muted">在你的正常范围内：{normal.map((d) => `${name[d.metric]} ${show(d.metric, d.recent)}（平时 ${show(d.metric, d.baseline)}）`).join('；')}</div>}
        {w.state !== 'insufficient' && <div className="small">体重趋势：{w.state === 'steady' ? <>基本持平，在 {w.to} 公斤上下。单日的涨跌是水分，不用管。</> : <><strong>每周{w.state === 'rising' ? '增加' : '减少'}约 {Math.abs(w.perWeek ?? 0)} 公斤</strong>（按 {w.measurements} 次测量拟合，从 {w.from} 到 {w.to} 公斤）{Math.abs(w.perWeek ?? 0) > 1 ? '。每周超过 1 公斤的变化偏快，通常难以保持。' : '。'}</>}</div>}
        {/* Against the person's own targets: what is owed and how to pay it back, not a score. */}
        {debt?.state === 'debt' && <div className="digest-item"><div className="small strong"><span className="badge badge-amber">睡眠欠账</span> 最近 {debt.nights} 晚比你的目标（每晚 {debt.target} 小时）一共少睡 {debt.debtHours} 小时</div><div className="small" style={{ marginTop: 3 }}>平均 {debt.average} 小时，最短的一晚 {debt.shortest} 小时。接下来 {debt.repayNights} 晚每晚早睡一小时，能补回来；周末一次补一大觉补不回来，还会打乱作息。</div></div>}
        {debt?.state === 'none' && <div className="small muted">睡眠：最近 {debt.nights} 晚平均 {debt.average} 小时，没有欠账（目标 {debt.target} 小时）。</div>}
        {protein?.state === 'low' && <div className="digest-item"><div className="small strong"><span className="badge badge-amber">蛋白质不足</span> 有记录的 {protein.days} 天里只有 {protein.daysMet} 天达到目标（{protein.target} 克）</div><div className="small" style={{ marginTop: 3 }}>平均每天 {protein.average} 克，差 {protein.shortPerDay} 克，大约是 {Math.max(1, Math.round((protein.shortPerDay ?? 0) / 25))} 份掌心大小的肉、鱼或豆制品。</div></div>}
        {protein?.state === 'ok' && <div className="small muted">蛋白质：有记录的 {protein.days} 天平均 {protein.average} 克，{protein.daysMet} 天达到目标（{protein.target} 克）。</div>}
        {short.length > 0 && <div className="small muted">记录还不够：{short.map((d) => d.baselineDays >= data.minBaseline ? `${name[d.metric]}（最近 ${data.recentDays} 天里只有 ${d.recentDays} 天有记录）` : `${name[d.metric]}（基线 ${d.baselineDays}/${data.minBaseline} 天）`).join('；')}。</div>}
        {w.state === 'insufficient' && w.measurements > 0 && <div className="small muted">体重只有 {w.measurements} 次测量；两周内量满 6 次才看得出趋势。</div>}
      </div>
    </section>
  );
}
