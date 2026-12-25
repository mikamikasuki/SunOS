'use client';
import { Plus, Sigma, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { PayoffChart } from './charts';
import { MissingList, pct, StatGrid, tone, usd } from './common';

const strategies: [string, string][] = [
  ['long_call', '买入看涨'], ['long_put', '买入看跌'], ['covered_call', '备兑看涨'], ['cash_secured_put', '现金担保卖看跌'], ['protective_put', '保护性看跌'], ['collar', '领口策略'],
  ['bull_call_spread', '牛市看涨价差'], ['bear_put_spread', '熊市看跌价差'], ['bull_put_spread', '牛市看跌价差（收权利金）'], ['bear_call_spread', '熊市看涨价差（收权利金）'],
  ['long_straddle', '买入跨式'], ['short_straddle', '卖出跨式'], ['long_strangle', '买入宽跨式'], ['short_strangle', '卖出宽跨式'], ['iron_condor', '铁鹰'], ['iron_butterfly', '铁蝶'], ['call_butterfly', '看涨蝶式'],
];

interface Leg { kind: 'call' | 'put' | 'stock'; side: 1 | -1; qty: number; strike?: number; price: number; iv?: number; T?: number; priceSource?: string; multiplier?: number }

export function StrategyBuilder({ symbol, expirations = [] }: { symbol: string; expirations?: string[] }) {
  const ui = useUi();
  const [strategy, setStrategy] = useState('iron_condor');
  const [expiry, setExpiry] = useState<string>('');
  const [iv, setIv] = useState('');
  const [volShift, setVolShift] = useState(0);
  const [legs, setLegs] = useState<Leg[] | null>(null);
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const run = async (custom?: Leg[]) => {
    setBusy(true);
    try {
      const r = await api('/invest/strategy', { body: { symbol, strategy: custom ? undefined : strategy, legs: custom, expiry: expiry || undefined, iv: iv ? Number(iv) / 100 : undefined, volShift } });
      setRes(r); setLegs(r.legs);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  useEffect(() => { void run(); }, [symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  const setLeg = (i: number, patch: Partial<Leg>) => setLegs(legs!.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const a = res?.analysis;
  return (
    <div className="icard">
      <div className="row between wrap gap-8"><h3 className="row gap-6"><Sigma size={15} />期权策略构建器</h3>{busy && <Spinner />}</div>
      <div className="row wrap gap-8">
        <select className="input input-sm" style={{ width: 190 }} value={strategy} onChange={(e) => setStrategy(e.target.value)} aria-label="策略">{strategies.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <select className="input input-sm" style={{ width: 150 }} value={expiry} onChange={(e) => setExpiry(e.target.value)} aria-label="到期日"><option value="">自动选到期日</option>{expirations.slice(0, 30).map((e) => <option key={e} value={e}>{e}</option>)}</select>
        <input className="input input-sm" style={{ width: 120 }} placeholder="IV %（可空）" value={iv} onChange={(e) => setIv(e.target.value)} aria-label="定价波动率" />
        <label className="row gap-6 small">IV 平移<input type="range" min={-20} max={40} step={5} value={volShift * 100} onChange={(e) => setVolShift(Number(e.target.value) / 100)} /><span className="num" style={{ width: 40 }}>{volShift >= 0 ? '+' : ''}{Math.round(volShift * 100)}</span></label>
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => run()}>按模板生成</button>
      </div>
      {legs && (
        <div className="legs">
          {legs.some((l) => l.priceSource?.includes('报价流动性不足')) && <p className="small muted">部分匹配合约流动性不足，已跳过其报价并改用 BSM 假设价；这些价格及相关盈亏指标不是可成交报价。</p>}
          {legs.length === 0 && <p className="small muted">尚未添加策略腿</p>}
          {legs.map((l, i) => (
            <div key={i} className="leg-row">
              <select className="input input-sm" value={l.side} onChange={(e) => setLeg(i, { side: Number(e.target.value) as 1 | -1 })} aria-label="方向"><option value={1}>买入</option><option value={-1}>卖出</option></select>
              <select className="input input-sm" value={l.kind} onChange={(e) => setLeg(i, { kind: e.target.value as Leg['kind'] })} aria-label="类型"><option value="call">看涨</option><option value="put">看跌</option><option value="stock">正股</option></select>
              {l.kind !== 'stock' ? <input className="input input-sm" type="number" value={l.strike ?? ''} onChange={(e) => setLeg(i, { strike: Number(e.target.value) })} aria-label="行权价" /> : <span className="small muted">成本 {usd(l.price)}</span>}
              <input className="input input-sm" type="number" min={1} value={l.qty} onChange={(e) => setLeg(i, { qty: Math.max(1, Number(e.target.value)) })} aria-label="数量" />
              <span className="tiny faint">{l.kind === 'stock' ? '股' : `张 · ${usd(l.price)} · ${l.priceSource ?? ''}`}</span>
              <button className="btn btn-ghost btn-icon btn-xs" onClick={() => setLegs(legs.filter((_, k) => k !== i))} aria-label="删除这条腿"><Trash2 size={13} /></button>
            </div>
          ))}
          <div className="row gap-8">
            <button className="btn btn-xs" onClick={() => setLegs([...legs, { kind: 'call', side: 1, qty: 1, strike: Math.round(res?.S ?? 100), price: 0, T: res?.T, iv: res?.sigma }])}><Plus size={12} />添加一条腿</button>
            <button className="btn btn-xs btn-soft" disabled={busy} onClick={() => run(legs.map((l) => ({ ...l, T: l.T ?? res?.T, iv: l.iv ?? res?.sigma })))}>按这些腿重新计算</button>
          </div>
        </div>
      )}
      {res && a && legs && legs.length > 0 && (
        <>
          <PayoffChart label={`${res.strategyName} 盈亏图`} expiry={a.payoff} today={res.todayCurve} spot={res.S} breakevens={a.breakevens}
            caption={`标的 ${usd(res.S)}；${legs.some((leg) => leg.kind !== 'stock') ? `曲线为首个期权到期时点（${(a.horizonYears * 365).toFixed(1)} 天后），其他尚未到期的腿按模型估值` : '曲线为当前时点的持股盈亏'}；定价波动率 ${pct(res.sigma)}（${res.sigmaSource}）。各腿价格来源见上方。`} />
          <div className="stat-grid">
            <div className="stat"><span className="k">{a.netDebit >= 0 ? '净支出' : '净收入'}</span><span className="v">{usd(Math.abs(a.netDebit), 0)}</span></div>
            <div className="stat"><span className="k">最大盈利</span><span className="v up">{a.maxGain === null || !Number.isFinite(a.maxGain) ? '无上限' : usd(a.maxGain, 0)}</span></div>
            <div className="stat"><span className="k">最大亏损</span><span className="v down">{a.maxLoss === null || !Number.isFinite(a.maxLoss) ? '无下限' : usd(a.maxLoss, 0)}</span></div>
            <div className="stat"><span className="k">盈亏平衡</span><span className="v">{a.breakevens.map((b: number) => b.toFixed(2)).join(' / ') || '—'}</span></div>
            <div className="stat" title="风险中性、对数正态假设下到期盈利的概率"><span className="k">盈利概率（模型）</span><span className="v">{pct(a.probProfit, 0)}</span></div>
            <div className="stat"><span className="k">每日 theta</span><span className={`v ${tone(res.greeks.theta)}`}>{usd(res.greeks.theta, 0)}</span></div>
            <div className="stat"><span className="k">vega / 1 个波动率点</span><span className={`v ${tone(res.greeks.vega)}`}>{usd(res.greeks.vega, 0)}</span></div>
            <div className="stat"><span className="k">等效股数 delta</span><span className="v">{typeof res.greeks.delta === 'number' && Number.isFinite(res.greeks.delta) ? res.greeks.delta.toFixed(1) : '—'}</span></div>
          </div>
          <div className="table-scroll"><table className="itable"><thead><tr><th>天数 \ 标的变动</th>{res.grid[0].row.map((c: any) => <th key={c.move} className="r">{c.move >= 0 ? '+' : ''}{Math.round(c.move * 100)}%</th>)}</tr></thead>
            <tbody>{res.grid.map((r: any) => <tr key={r.days}><td>{Number(r.days.toFixed(2))} 天后</td>{r.row.map((c: any) => <td key={c.move} className={`r ${tone(c.pnl)}`}>{usd(c.pnl, 0)}</td>)}</tr>)}</tbody></table></div>
          <div className="table-scroll"><table className="itable"><thead><tr><th>{res.volDays} 天后 · IV 变化 \ 标的</th>{res.volGrid[0].row.map((c: any) => <th key={c.move} className="r">{c.move >= 0 ? '+' : ''}{Math.round(c.move * 100)}%</th>)}</tr></thead>
            <tbody>{res.volGrid.map((r: any) => <tr key={r.volShift}><td>IV {r.volShift >= 0 ? '+' : ''}{Math.round(r.volShift * 100)} 点</td>{r.row.map((c: any) => <td key={c.move} className={`r ${tone(c.pnl)}`}>{usd(c.pnl, 0)}</td>)}</tr>)}</tbody></table></div>
          <details><summary className="small muted">模型价对照（欧式 BSM、美式二叉树）</summary><StatGrid facts={res.facts.facts} match={(f: any) => /模型价|提前行权/.test(f.label)} /></details>
          <MissingList facts={res.facts} />
        </>
      )}
    </div>
  );
}
