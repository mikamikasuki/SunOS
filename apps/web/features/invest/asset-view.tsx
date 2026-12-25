'use client';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';
import { Skeleton } from '@/components/ui/misc';
import { api } from '@/lib/api';
import type { AssetAnalysis, InvestFact, InvestSection } from '@/lib/types';
import { Heatmap, HBars, Histogram, SeriesChart, SignedBars } from './charts';
import { FactsTable, MissingList, pct, SourceChips, StatGrid, tone, usd } from './common';
import { BondCalculator } from './bond-calc';
import { StrategyBuilder } from './strategy';

export function useAsset(symbol: string | null, opts: { peers?: string[]; probs?: [number, number, number]; sharesPerUnit?: number; shareRatios?: Record<string, number> } = {}) {
  return useSWR<AssetAnalysis>(symbol ? ['invest-asset', symbol, (opts.peers ?? []).join(','), (opts.probs ?? []).join(','), opts.sharesPerUnit ?? null, JSON.stringify(opts.shareRatios ?? {})] : null,
    () => api('/invest/asset', { body: { symbol, peers: opts.peers?.length ? opts.peers : undefined, probs: opts.probs, sharesPerUnit: opts.sharesPerUnit, shareRatios: opts.shareRatios } }), { revalidateOnFocus: false, keepPreviousData: false });
}

const by = (facts: InvestFact[], section: string) => facts.filter((f) => f.section === section);
const asOfCaption = (s: InvestSection, a: AssetAnalysis) => `来源：${s.sources.filter(Boolean).join('、') || '—'} · 数据截至 ${a.asOf}`;

export function AssetHeader({ a }: { a: AssetAnalysis }) {
  const f = (l: string) => a.facts.facts.find((x) => x.label === l);
  const last = f('最新收盘价') ?? f('最新收益率（%）');
  const chg = f('最近一日涨跌');
  return (
    <div className="invest-head">
      <div>
        <div className="row gap-8"><span className="badge">{({ stock: '股票', etf: 'ETF', fund: '基金', index: '指数', bond: '债券/利率', fx: '外汇', crypto: '加密资产', commodity: '大宗商品', reit: 'REIT' } as Record<string, string>)[a.asset.type] ?? a.asset.type}</span><span className="muted small">{a.asset.name ?? a.asset.symbol}</span></div>
        <div className="row gap-10" style={{ alignItems: 'baseline', marginTop: 4 }}>
          <span className="invest-price">{last?.display ?? '—'}</span>
          {chg && <span className={`strong ${tone(chg.value)}`}>{chg.value >= 0 ? '+' : ''}{chg.display}</span>}
        </div>
        <div className="invest-sub">{last ? <>截至 {last.asOf} · {last.source}</> : '行情不可用'}</div>
      </div>
      <div className="grow" />
      <SourceChips sources={a.sources} />
    </div>
  );
}

function Snapshot({ s, a }: { s: InvestSection; a: AssetAnalysis }) {
  const d = s.data;
  const facts = by(a.facts.facts, 'snapshot');
  const base = d.series[0]?.close;
  const percentPath = d.series.length > 0 && d.series.every((p: any, i: number) => Number.isFinite(p.close) && (i === d.series.length - 1 ? p.close >= 0 : p.close > 0));
  const benchMap = new Map<string, number>((d.bench?.series ?? []).map((p: any) => [p.date, p.value]));
  const benchPoints = d.bench?.series?.filter((p: any) => p.date >= d.series[0]?.date) ?? [];
  const benchBase = benchPoints[0]?.value;
  const benchPath = benchPoints.length > 0 && benchPoints.every((p: any, i: number) => Number.isFinite(p.value) && (i === benchPoints.length - 1 ? p.value >= 0 : p.value > 0));
  const levels = d.isYield || !percentPath;
  const series = [{ name: a.asset.symbol, color: 'var(--series-1)', points: d.series.map((p: any) => ({ date: p.date, value: levels ? p.close : p.close / base - 1 })) }];
  if (!levels && benchPath && benchBase > 0) series.push({ name: d.bench.symbol, color: 'var(--series-2)', points: d.series.map((p: any) => ({ date: p.date, value: benchMap.has(p.date) ? benchMap.get(p.date)! / benchBase - 1 : null })) });
  return (
    <div className="isection">
      <div className="icard">
        <SeriesChart label={d.isYield ? '收益率走势（%）' : levels ? '收盘价走势' : '累计收益（与基准对比）'} series={series} percent={!levels} caption={asOfCaption(s, a)} />
        {!d.isYield && !percentPath && <p className="small muted">价格路径包含零或负数，无法定义完整的累计百分比收益；显示原始价格。</p>}
        {!d.isYield && <SeriesChart label="回撤" height={120} series={[{ name: '回撤', color: 'var(--series-8)', points: d.drawdown.series.map((p: any) => ({ date: p.date, value: p.value })) }]} percent caption="相对此前最高点的跌幅" />}
      </div>
      {d.rs?.length > 0 && <div className="icard"><SeriesChart label={`相对强弱（${a.asset.symbol} ÷ ${d.bench?.symbol}，起点为 1）`} height={150} series={[{ name: '相对强弱', color: 'var(--series-7)', points: d.rs.map((p: any) => ({ date: p.date, value: p.value })) }]} refs={[{ value: 1 }]} format={(v) => v.toFixed(2)} caption="向上表示跑赢基准，向下表示跑输" /></div>}
      {d.rolling?.length > 0 && <div className="icard"><SeriesChart label={`63 日滚动 beta 与相关系数（相对 ${d.bench?.symbol}）`} height={150} series={[{ name: 'beta', color: 'var(--series-1)', points: d.rolling.map((r: any) => ({ date: r.date, value: Number.isFinite(r.beta) ? r.beta : null })) }, { name: '相关系数', color: 'var(--series-3)', points: d.rolling.map((r: any) => ({ date: r.date, value: Number.isFinite(r.corr) ? r.corr : null })) }]} refs={[{ value: 1 }, { value: 0 }]} format={(v) => v.toFixed(2)} caption="beta 和相关系数随时间变化时，用全样本的单一数值会低估或高估市场敏感度" /></div>}
      <div className="icard"><h3>关键数据</h3><StatGrid facts={facts} /></div>
      {d.drawdown.episodes?.length > 0 && (
        <div className="icard"><h3>最深的几次回撤</h3>
          <div className="table-scroll"><table className="itable"><thead><tr><th>开始（高点）</th><th>最低点</th><th>恢复</th><th className="r">跌幅</th><th className="r">持续天数</th></tr></thead>
            <tbody>{d.drawdown.episodes.map((e: any) => <tr key={e.peakDate}><td>{e.peakDate}</td><td>{e.troughDate}</td><td>{e.recoveryDate ?? '尚未恢复'}</td><td className="r down">{pct(e.depth)}</td><td className="r">{Math.round(e.days)}</td></tr>)}</tbody></table></div>
        </div>
      )}
    </div>
  );
}

function Technical({ s, a }: { s: InvestSection; a: AssetAnalysis }) {
  const d = s.data;
  const c = d.chart as any[];
  const P = (k: string) => c.map((x) => ({ date: x.date, value: Number.isFinite(x[k]) ? x[k] : null }));
  const facts = by(a.facts.facts, 'technical');
  const zones = d.zones as any[];
  return (
    <div className="isection">
      <div className="icard">
        <SeriesChart label="价格、均线与布林带（近 3 年）" height={260} series={[{ name: '收盘', color: 'var(--series-1)', points: P('close') }, { name: '50 日均线', color: 'var(--series-2)', points: P('sma50'), width: 1.5 }, { name: '200 日均线', color: 'var(--series-7)', points: P('sma200'), width: 1.5 }]}
          band={{ upper: c.map((x) => (Number.isFinite(x.bbU) ? x.bbU : null)), lower: c.map((x) => (Number.isFinite(x.bbL) ? x.bbL : null)), color: 'var(--series-1)', name: '布林带（20 日，2σ）' }}
          refs={zones.map((z) => ({ value: z.mid, label: `${z.kind === 'support' ? '支撑' : '阻力'} ${z.mid.toFixed(2)}` }))} caption={asOfCaption(s, a)} />
        <SeriesChart label="RSI(14)" height={120} series={[{ name: 'RSI', color: 'var(--series-5)', points: P('rsi') }]} yDomain={[0, 100]} refs={[{ value: 70, label: '70' }, { value: 30, label: '30' }]} format={(v) => v.toFixed(0)} />
        <SignedBars label="MACD 柱（12, 26, 9）" points={P('hist')} />
      </div>
      <div className="icard"><h3>当前读数</h3><StatGrid facts={facts} match={(f) => !/^回测|^信号统计/.test(f.label)} />
        {d.trend && <p className="small muted" style={{ margin: 0 }}>趋势状态：<b>{({ uptrend: '上升趋势', downtrend: '下降趋势', range: '区间或转折' } as Record<string, string>)[d.trend.label] ?? '无法计算'}</b>{d.trend.cross ? `；最近一次 50/200 日均线${d.trend.cross.kind === 'golden' ? '金叉' : '死叉'}在 ${d.trend.crossDate ?? '更早'}` : ''}</p>}
      </div>
      {d.backtests?.length > 0 && (
        <div className="icard"><h3>这些信号在 {a.asset.symbol} 上历史上靠不靠谱</h3>
          <p className="small muted" style={{ margin: 0 }}>每次买卖按单边 {d.costs.feeBps + d.costs.slippageBps} 个基点计入费用和滑点，信号在收盘确认、次日持有。</p>
          <div className="table-scroll"><table className="itable"><thead><tr><th>规则</th><th className="r">总收益</th><th className="r">年化</th><th className="r">最大回撤</th><th className="r">交易次数</th><th className="r">胜率</th><th className="r">持仓时间</th></tr></thead>
            <tbody>
              {d.backtests.map((b: any) => <tr key={b.rule}><td>{b.label}</td><td className={`r ${tone(b.totalReturn)}`}>{pct(b.totalReturn)}</td><td className="r">{pct(b.cagr)}</td><td className="r down">{pct(b.maxDrawdown)}</td><td className="r">{b.trades}</td><td className="r">{b.trades ? pct(b.winRate, 0) : '—'}</td><td className="r">{pct(b.exposure, 0)}</td></tr>)}
              <tr className="dim"><td>买入持有</td><td className={`r ${tone(d.backtests[0].buyHold.totalReturn)}`}>{pct(d.backtests[0].buyHold.totalReturn)}</td><td className="r">{pct(d.backtests[0].buyHold.cagr)}</td><td className="r">{pct(d.backtests[0].buyHold.maxDrawdown)}</td><td className="r">—</td><td className="r">—</td><td className="r">100%</td></tr>
            </tbody></table></div>
          <h3 style={{ marginTop: 6 }}>信号出现后的表现</h3>
          <div className="table-scroll"><table className="itable"><thead><tr><th>信号</th><th className="r">样本数</th><th className="r">上涨概率</th><th className="r">全部交易日基准</th><th className="r">平均收益</th><th className="r">10%–90% 区间</th></tr></thead>
            <tbody>{d.studies.map((x: any) => <tr key={x.label} className={x.reliable ? '' : 'dim'}><td>{x.label}{x.reliable ? '' : '（样本少，不可靠）'}</td><td className="r">{x.signals}</td><td className="r">{x.signals ? pct(x.hitRate, 0) : '—'}</td><td className="r">{pct(x.baseHitRate, 0)}</td><td className={`r ${tone(x.meanForward)}`}>{x.signals ? pct(x.meanForward) : '—'}</td><td className="r">{x.signals ? `${pct(x.p10)} ~ ${pct(x.p90)}` : '—'}</td></tr>)}</tbody></table></div>
        </div>
      )}
    </div>
  );
}

function Fundamentals({ s, a }: { s: InvestSection; a: AssetAnalysis }) {
  const d = s.data;
  const years = d.years as any[];
  const st = d.statements as any[];
  const b = (v: number | null) => (v === null || v === undefined ? '—' : Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : `${(v / 1e6).toFixed(0)}M`);
  return (
    <div className="isection">
      <div className="icard"><h3>年度趋势（{d.currency ?? 'USD'}）</h3>
        <div className="table-scroll"><table className="itable"><thead><tr><th>财年</th><th className="r">营收</th><th className="r">增速</th><th className="r">毛利率</th><th className="r">经营利润率</th><th className="r">净利润</th><th className="r">自由现金流</th><th className="r">ROIC</th><th className="r">稀释股本变化</th></tr></thead>
          <tbody>{years.map((y) => { const row = st.find((x) => x.end === y.end) ?? {}; return <tr key={y.end}><td>{y.fiscalYear}（{y.end}）</td><td className="r">{b(row.revenue)}</td><td className={`r ${tone(y.revenueGrowth)}`}>{pct(y.revenueGrowth)}</td><td className="r">{pct(y.grossMargin)}</td><td className="r">{pct(y.operatingMargin)}</td><td className="r">{b(row.netIncome)}</td><td className="r">{b(y.fcf)}</td><td className="r">{pct(y.roic)}</td><td className="r">{pct(y.shareChange)}</td></tr>; })}</tbody></table></div>
        <div className="ichart-caption tiny faint">{asOfCaption(s, a)}（SEC XBRL 年报，最近一期截至 {d.asOf}）</div>
      </div>
      <div className="igrid">
        <div className="icard"><h3>质量与资产负债表</h3><StatGrid facts={by(a.facts.facts, 'fundamentals')} match={(f) => !/财年|^警示/.test(f.label)} /></div>
        <div className="icard">
          <h3>质量检查</h3>
          {d.piotroski && <div className="small"><b>Piotroski F 分 {d.piotroski.score} / {d.piotroski.of}</b><ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{d.piotroski.tests.map((t: any) => <li key={t.name} className={t.pass === null ? 'faint' : t.pass ? 'check-ok' : 'check-bad'}>{t.name}：{t.pass === null ? '数据不足' : t.pass ? '是' : '否'}</li>)}</ul></div>}
          {d.altman && <div className="small">Altman Z：<b>{d.altman.z.toFixed(2)}</b>（{({ safe: '安全区', grey: '灰色区', distress: '困境区' } as Record<string, string>)[d.altman.zone]}，原始模型针对制造业）</div>}
          <h3 style={{ marginTop: 6 }}>会计警示</h3>
          {d.flags.length ? <ul style={{ margin: 0, paddingLeft: 18 }} className="small">{d.flags.map((f: any) => <li key={f.code} className={f.severity === 'warn' ? 'check-bad' : ''}>{f.message}</li>)}</ul> : <p className="small muted" style={{ margin: 0 }}>检查了应收与存货增速、利润与现金流背离、应计比率、稀释、商誉占比、利息保障、流动性、股权激励和利润率走势，没有触发警示。</p>}
          {d.insider && <p className="small muted" style={{ margin: 0 }}>近 90 天内部人申报（Form 4）{d.insider.form4_90d} 份{d.insider.latest ? `，最近一份 ${d.insider.latest}` : ''}。</p>}
        </div>
      </div>
    </div>
  );
}

function Valuation({ s, a, probs, setProbs }: { s: InvestSection; a: AssetAnalysis; probs: [number, number, number]; setProbs: (p: [number, number, number]) => void }) {
  const d = s.data;
  const [draft, setDraft] = useState(probs.map((p) => Math.round(p * 100)));
  const g = d.grid as any[] | null;
  const facts = by(a.facts.facts, 'valuation');
  return (
    <div className="isection">
      <div className="icard"><h3>倍数与市场隐含</h3><StatGrid facts={facts} match={(f) => !/^敏感性|^情景|^DCF 假设|^同行 /.test(f.label)} /></div>
      {d.assumptions && d.dcf && (
        <div className="igrid">
          <div className="icard"><h3>DCF 假设</h3>
            <table className="itable"><tbody>
              <tr><td>基期自由现金流</td><td className="r">{usd(d.assumptions.fcf0, 0)}</td></tr>
              <tr><td>起始增速 → 永续增速（{d.assumptions.years} 年线性收敛）</td><td className="r">{pct(d.assumptions.startGrowth)} → {pct(d.assumptions.terminalGrowth)}</td></tr>
              <tr><td>折现率 WACC</td><td className="r">{pct(d.assumptions.wacc)}</td></tr>
              <tr><td>无风险利率{d.assumptions.riskFreeAssumed ? '（数据不可用，按假设）' : ''} / beta / 股权风险溢价</td><td className="r">{pct(d.assumptions.riskFree)} / {d.assumptions.beta.toFixed(2)} / {pct(d.assumptions.equityPremium)}</td></tr>
              <tr><td>净债务</td><td className="r">{usd(d.assumptions.netDebt, 0)}</td></tr>
              <tr><td><b>每股价值（基准假设）</b></td><td className="r"><b>{usd(d.dcf.perShare)}</b>（现价 {usd(d.price)}）</td></tr>
              <tr><td>终值占企业价值</td><td className="r">{pct(d.dcf.terminalShare)}</td></tr>
              {d.reverse?.solvable && <tr><td>反向 DCF：现价隐含的年增速</td><td className="r">{pct(d.reverse.impliedGrowth)}</td></tr>}
            </tbody></table>
          </div>
          {g && <div className="icard"><Heatmap label="敏感性：每股价值（折现率 × 永续增长率）" rows={g.map((r) => pct(r.wacc))} cols={g[0].row.map((c: any) => pct(c.terminalGrowth))} values={g.map((r) => r.row.map((c: any) => c.perShare))} center={d.price} format={(v) => v.toFixed(0)} highlight={[2, 2]} caption={`颜色表示相对现价 ${usd(d.price)} 的高低（蓝高、红低）；框出的是基准假设。`} /></div>}
        </div>
      )}
      {d.scenarios?.length > 0 && (
        <div className="icard"><h3>情景（概率由你决定）</h3>
          <table className="itable"><thead><tr><th>情景</th><th className="r">起始增速</th><th className="r">折现率</th><th className="r">每股价值</th><th className="r">概率 %</th></tr></thead>
            <tbody>{d.scenarios.map((x: any, i: number) => <tr key={x.name}><td>{x.name}</td><td className="r">{pct(x.growth)}</td><td className="r">{pct(x.wacc)}</td><td className="r">{usd(x.perShare)}</td><td className="r"><input className="input input-sm" style={{ width: 64, textAlign: 'right' }} type="number" min={0} max={100} value={draft[i]} onChange={(e) => setDraft(draft.map((v, k) => (k === i ? Number(e.target.value) : v)))} /></td></tr>)}</tbody></table>
          <div className="row gap-8"><button className="btn btn-sm" disabled={draft.reduce((x, y) => x + y, 0) !== 100} onClick={() => setProbs(draft.map((v) => v / 100) as [number, number, number])}>按这组概率重新计算</button><span className="tiny faint">三项合计需要是 100%（当前 {draft.reduce((x, y) => x + y, 0)}%）。</span></div>
        </div>
      )}
      {d.peers?.length > 0 && <div className="icard"><h3>同行</h3><StatGrid facts={facts} match={(f) => /^同行 /.test(f.label)} /></div>}
    </div>
  );
}

function Options({ s, a }: { s: InvestSection; a: AssetAnalysis }) {
  const d = s.data;
  const chain = d.chain as any[];
  const loaded = [...new Set(chain.map((c) => c.expiry))].sort() as string[];
  const [exp, setExp] = useState<string>(d.expiry);
  const strikes = [...new Set(chain.filter((c) => c.expiry === exp).map((c) => c.strike))].sort((x, y) => x - y);
  const atm = strikes.reduce((b, k) => (Math.abs(k - d.underlying) < Math.abs(b - d.underlying) ? k : b), strikes[0]);
  const near = strikes.filter((k) => Math.abs(k / d.underlying - 1) < 0.25);
  const get = (t: string, k: number) => chain.find((c) => c.expiry === exp && c.type === t && c.strike === k);
  const cell = (c: any, f: (c: any) => string) => (c ? f(c) : '—');
  return (
    <div className="isection">
      <div className="icard"><h3>波动率与持仓</h3><StatGrid facts={by(a.facts.facts, 'options')} match={(f) => !/^期限结构/.test(f.label)} /></div>
      <div className="igrid">
        {d.skew?.smile?.length > 1 && <div className="icard"><SeriesChart label={`波动率微笑（${d.expiry}，虚值合约）`} series={[{ name: 'IV', color: 'var(--series-1)', points: d.skew.smile.map((p: any) => ({ date: String(p.strike), value: p.iv })) }]} percent caption={`横轴为行权价；来源 ${s.sources.join('、')}，${d.asOf.slice(0, 16)}`} /></div>}
        {d.termStructure?.length > 0 && <div className="icard"><HBars label="期限结构：各到期日平值 IV" items={d.termStructure.map((t: any) => ({ label: `${t.expiry}（${t.days} 天）`, value: t.atmIv }))} caption={d.termStructure.length < 2 ? '免费数据源每次只取一个到期日；要看完整期限结构请导入期权链 CSV。' : undefined} /></div>}
      </div>
      {d.cone?.length > 1 && <div className="icard"><h3>概率锥（按隐含波动率）</h3>
        <table className="itable"><thead><tr><th>期限</th><th className="r">IV</th><th className="r">±1σ 区间</th><th className="r">±2σ 区间</th></tr></thead>
          <tbody>{d.cone.map((c: any) => <tr key={c.days}><td>{c.days} 天</td><td className="r">{pct(c.iv)}</td><td className="r">{usd(c.low1)} ~ {usd(c.high1)}</td><td className="r">{usd(c.low2)} ~ {usd(c.high2)}</td></tr>)}</tbody></table>
        <p className="tiny faint" style={{ margin: 0 }}>按对数正态、零漂移计算，表示期权市场定价的波动幅度，不是价格预测；到期日之间按方差线性插值，超出已取到的到期日时沿用最近的 IV。</p></div>}
      {loaded.length > 1 && (() => {
        const buckets = [0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2];
        // Out-of-the-money contracts only: puts below spot, calls above; average IV of contracts within ±2.5% of each bucket.
        const cell = (e: string, m: number) => {
          const xs = chain.filter((c) => c.expiry === e && c.iv && (m < 1 ? c.type === 'put' : m > 1 ? c.type === 'call' : true) && Math.abs(c.strike / d.underlying - m) <= 0.025).map((c) => c.iv);
          return xs.length ? xs.reduce((a: number, b: number) => a + b, 0) / xs.length : null;
        };
        return <div className="icard"><Heatmap label="隐含波动率曲面（到期日 × 行权价/现价）" rows={loaded} cols={buckets.map((b) => `${Math.round(b * 100)}%`)} values={loaded.map((e) => buckets.map((b) => cell(e, b)))} center={d.atmIv} format={(v) => `${(v * 100).toFixed(0)}%`} caption={`颜色相对平值 IV ${pct(d.atmIv)}：蓝色更高、红色更低。左侧为虚值看跌，右侧为虚值看涨。`} /></div>;
      })()}
      <div className="icard"><div className="row between wrap gap-8"><h3>期权链 · {exp}（标的 {usd(d.underlying)}）</h3>{loaded.length > 1 && <div className="seg">{loaded.map((e) => <button key={e} aria-pressed={exp === e} onClick={() => setExp(e)}>{e}</button>)}</div>}</div>
        <div className="chain-wrap"><table className="chain"><thead><tr><th>看涨 IV</th><th>Δ</th><th>中间价</th><th>持仓</th><th>行权价</th><th>持仓</th><th>中间价</th><th>Δ</th><th>看跌 IV</th></tr></thead>
          <tbody>{near.map((k) => { const c = get('call', k), p = get('put', k); return <tr key={k} className={k === atm ? 'atm' : ''}><td className={k < d.underlying ? 'itm' : ''}>{cell(c, (x) => pct(x.iv))}</td><td>{cell(c, (x) => x.delta?.toFixed(2) ?? '—')}</td><td>{cell(c, (x) => x.mid?.toFixed(2) ?? '—')}</td><td>{cell(c, (x) => x.openInterest ?? '—')}</td><td className="k">{k}</td><td>{cell(p, (x) => x.openInterest ?? '—')}</td><td>{cell(p, (x) => x.mid?.toFixed(2) ?? '—')}</td><td>{cell(p, (x) => x.delta?.toFixed(2) ?? '—')}</td><td className={k > d.underlying ? 'itm' : ''}>{cell(p, (x) => pct(x.iv))}</td></tr>; })}</tbody></table></div>
        <div className="ichart-caption tiny faint">IV 缺失时由买卖中间价反解（BSM）；Δ 为模型值。来源 {s.sources.join('、')}，{d.asOf.slice(0, 16)}。</div>
      </div>
      <StrategyBuilder symbol={a.asset.priceSymbol} expirations={d.expirations} />
    </div>
  );
}

function Events({ s, a }: { s: InvestSection; a: AssetAnalysis }) {
  const d = s.data;
  return (
    <div className="isection">
      <div className="icard"><h3>事件数据</h3><StatGrid facts={by(a.facts.facts, 'events')} /></div>
      <div className="igrid">
        {d.earnings?.length > 0 && <div className="icard"><h3>历次财报（8-K 2.02）后的价格反应</h3>
          <table className="itable"><thead><tr><th>公告日</th><th className="r">首日</th><th className="r">5 日</th><th /></tr></thead>
            <tbody>{d.earnings.map((e: any) => <tr key={e.date}><td>{e.date}</td><td className={`r ${tone(e.move1d)}`}>{pct(e.move1d)}</td><td className={`r ${tone(e.move5d)}`}>{pct(e.move5d)}</td><td><a href={e.url} target="_blank" rel="noreferrer" className="faint"><ExternalLink size={12} /></a></td></tr>)}</tbody></table>
          {d.nextEarnings ? <p className="tiny faint" style={{ margin: 0 }}>下次财报 {d.nextEarnings.date}（Alpha Vantage 财报日历）{d.nextEarnings.estimate !== null ? `，一致预期 EPS ${usd(d.nextEarnings.estimate)}` : ''}。</p>
            : d.nextEarningsEstimate && <p className="tiny faint" style={{ margin: 0 }}>下次财报窗口约 {d.nextEarningsEstimate}（按上次公告加一个季度推算，不是官方日期；配置 Alpha Vantage 密钥后显示官方日程）。</p>}
        </div>}
        <div className="icard"><h3>即将到来的宏观日期</h3><ul style={{ margin: 0, paddingLeft: 18 }} className="small">{d.macroDates.map((m: any) => <li key={m.date}>{m.date} · {m.label}</li>)}</ul>
          {d.dividends?.length > 0 && <><h3>最近分红</h3><ul style={{ margin: 0, paddingLeft: 18 }} className="small">{d.dividends.slice(-6).reverse().map((x: any) => <li key={x.date}>{x.date} · 每股 {usd(x.amount, 4)}</li>)}</ul></>}
        </div>
      </div>
      {d.filings?.length > 0 && <div className="icard"><h3>最近的公告</h3>
        <div className="table-scroll"><table className="itable"><thead><tr><th>日期</th><th>类型</th><th>事项</th><th /></tr></thead>
          <tbody>{d.filings.slice(0, 15).map((f: any) => <tr key={f.accession}><td>{f.date}</td><td>{f.form}</td><td className="faint">{f.items ?? ''}</td><td><a href={f.url} target="_blank" rel="noreferrer" className="faint"><ExternalLink size={12} /></a></td></tr>)}</tbody></table></div></div>}
    </div>
  );
}

function Macro({ s, a }: { s: InvestSection; a: AssetAnalysis }) {
  const d = s.data;
  const tenorYield = a.asset.type === 'bond' ? (a.facts.facts.find((f) => f.label === '10 年期美债收益率')?.value ?? null) : null;
  const ys = d.series as Record<string, { date: string; value: number }[]>;
  const dates = (ys.rate10y ?? ys.rate2y ?? []).map((p) => p.date);
  const map = (k: string) => new Map((ys[k] ?? []).map((p) => [p.date, p.value]));
  const m10 = map('rate10y'), m2 = map('rate2y'), m3 = map('rate3m');
  return (
    <div className="isection">
      <div className="icard"><h3>宏观与敏感度</h3><StatGrid facts={by(a.facts.facts, 'macro')} match={(f) => !/^行业轮动/.test(f.label)} /></div>
      <div className="igrid">
        {dates.length > 0 && <div className="icard"><SeriesChart label="美债收益率（%）" series={[{ name: '10 年', color: 'var(--series-1)', points: dates.map((x) => ({ date: x, value: m10.get(x) ?? null })) }, { name: '2 年', color: 'var(--series-2)', points: dates.map((x) => ({ date: x, value: m2.get(x) ?? null })) }, { name: '3 个月', color: 'var(--series-3)', points: dates.map((x) => ({ date: x, value: m3.get(x) ?? null })) }]} format={(v) => v.toFixed(2)} caption="来源：美国财政部每日国债收益率曲线（或 FRED，如已配置）" /></div>}
 {a.asset.type === 'bond' && <BondCalculator defaultYield={tenorYield} />}
        {d.rotation?.length > 0 && <div className="icard"><HBars label="行业轮动：行业 ETF 近 3 个月收益" items={d.rotation.map((r: any) => ({ label: r.symbol, value: r.r3m, hint: `${r.source ?? '来源未知'} · ${r.asOf ?? '日期未知'}` }))} caption={d.rotation.map((r: any) => `${r.symbol}：${r.source ?? '来源未知'}，${r.asOf ?? '日期未知'}`).join('；')} /></div>}
      </div>
    </div>
  );
}

function Risk({ s, a }: { s: InvestSection; a: AssetAnalysis }) {
  const d = s.data;
  return (
    <div className="isection">
      <div className="igrid">
        <div className="icard"><h3>尾部风险</h3><StatGrid facts={by(a.facts.facts, 'risk')} match={(f) => !/^最差单日|区间/.test(f.label)} /></div>
        <div className="icard"><Histogram label="近两年日收益分布" bins={d.histogram} marker={{ value: d.q05, label: '5% 分位' }} caption={asOfCaption(s, a)} /></div>
      </div>
      <div className="igrid">
        <div className="icard"><h3>最差的五个交易日</h3><table className="itable"><tbody>{d.worst.map((w: any) => <tr key={w.date}><td>{w.date}</td><td className="r down">{pct(w.r)}</td></tr>)}</tbody></table></div>
        {!a.sections.find((x) => x.id === 'snapshot')?.data?.isYield && <div className="icard"><h3>数据支持的一年波动范围</h3>
          <p className="small muted" style={{ margin: 0 }}>按近两年实现波动率 {pct(d.vol)}、零漂移的对数正态分布推算，表示历史波动幅度下价格可能落在的范围，不是预测。</p>
          <table className="itable"><tbody>{d.ranges.map((r: any) => <tr key={r.k}><td>±{r.k}σ</td><td className="r">{usd(r.low)} ~ {usd(r.high)}</td></tr>)}</tbody></table></div>}
      </div>
    </div>
  );
}

export function SectionView({ id, a, probs, setProbs }: { id: string; a: AssetAnalysis; probs: [number, number, number]; setProbs: (p: [number, number, number]) => void }) {
  const s = a.sections.find((x) => x.id === id);
  if (!s) return null;
  if (!s.available) return <div className="isection"><div className="warn-line">{s.label}暂时不可用：{s.reason}</div><MissingList facts={a.facts} section={id} /></div>;
  const body = id === 'snapshot' ? <Snapshot s={s} a={a} /> : id === 'technical' ? <Technical s={s} a={a} /> : id === 'fundamentals' ? <Fundamentals s={s} a={a} /> : id === 'valuation' ? <Valuation s={s} a={a} probs={probs} setProbs={setProbs} /> : id === 'options' ? <Options s={s} a={a} /> : id === 'events' ? <Events s={s} a={a} /> : id === 'macro' ? <Macro s={s} a={a} /> : <Risk s={s} a={a} />;
  return <div className="isection">{body}<MissingList facts={a.facts} section={id} /></div>;
}

export function AssetLoading({ symbol, onRetry, error }: { symbol: string; onRetry?: () => void; error?: Error }) {
  if (error) return <div className="isection"><div className="warn-line">取数失败：{error.message}</div>{onRetry && <button className="btn btn-sm" onClick={onRetry}><RefreshCw />重试</button>}</div>;
  return <div className="isection"><p className="small muted">正在获取 {symbol} 的行情、财报和宏观数据并计算指标…第一次可能需要半分钟，之后会走缓存。</p><Skeleton height={240} /><Skeleton height={120} /></div>;
}

export { FactsTable };
