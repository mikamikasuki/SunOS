'use client';
import { Calculator } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { pct } from './common';

/** Fixed-rate bond calculator built on the tested bond math (exact repricing shown next to the duration + convexity estimate). */
export function BondCalculator({ defaultYield }: { defaultYield?: number | null }) {
  const ui = useUi();
  const [f, setF] = useState({ coupon: '4', years: '10', ytm: defaultYield ? (defaultYield * 100).toFixed(2) : '4.5', price: '', freq: '2' });
  const [r, setR] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { setR(await api('/invest/bond', { body: { couponRate: Number(f.coupon) / 100, years: Number(f.years), frequency: Number(f.freq), ...(f.price ? { price: Number(f.price) } : { ytm: Number(f.ytm) / 100 }) } })); }
    catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="icard">
      <h3 className="row gap-6"><Calculator size={15} />债券计算器</h3>
      <div className="holding-form">
        <label className="small">票面利率 %<input className="input input-sm" value={f.coupon} onChange={(e) => setF({ ...f, coupon: e.target.value })} /></label>
        <label className="small">剩余年限<input className="input input-sm" value={f.years} onChange={(e) => setF({ ...f, years: e.target.value })} /></label>
        <label className="small">到期收益率 %<input className="input input-sm" value={f.ytm} disabled={!!f.price} onChange={(e) => setF({ ...f, ytm: e.target.value })} /></label>
        <label className="small">或价格（面值 100）<input className="input input-sm" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} placeholder="可空" /></label>
        <label className="small">每年付息次数<select className="input input-sm" value={f.freq} onChange={(e) => setF({ ...f, freq: e.target.value })}><option value="1">1</option><option value="2">2</option><option value="4">4</option><option value="12">12</option></select></label>
        <button className="btn btn-sm" disabled={busy} onClick={run}>{busy ? <Spinner /> : null}计算</button>
      </div>
      {r && <>
        <p className="tiny faint">{r.pricingConvention}</p>
        <div className="stat-grid">
          <div className="stat"><span className="k">价格</span><span className="v">{r.price.toFixed(3)}</span></div>
          <div className="stat"><span className="k">到期收益率</span><span className="v">{pct(r.ytm, 2)}</span></div>
          <div className="stat"><span className="k">麦考利久期</span><span className="v">{r.macaulay.toFixed(2)} 年</span></div>
          <div className="stat"><span className="k">修正久期</span><span className="v">{r.modified.toFixed(2)}</span></div>
          <div className="stat"><span className="k">凸性</span><span className="v">{r.convexity.toFixed(1)}</span></div>
          <div className="stat"><span className="k">DV01（每 100 面值）</span><span className="v">{r.dv01.toFixed(4)}</span></div>
        </div>
        <table className="itable"><thead><tr><th>收益率变动</th><th className="r">精确重新定价</th><th className="r">久期 + 凸性估算</th><th className="r">只用久期</th></tr></thead>
          <tbody>{r.shocks.map((s: any) => <tr key={s.dy}><td>{s.dy > 0 ? '+' : ''}{Math.round(s.dy * 10000)} 个基点</td><td className={`r ${s.exact >= 0 ? 'up' : 'down'}`}>{pct(s.exact, 2)}</td><td className="r">{pct(s.approx, 2)}</td><td className="r">{pct(s.durationOnly, 2)}</td></tr>)}</tbody></table>
        <p className="tiny faint" style={{ margin: 0 }}>收益率变动越大，只用久期的估算偏差越大，凸性修正能缩小这个偏差。</p>
      </>}
    </div>
  );
}
