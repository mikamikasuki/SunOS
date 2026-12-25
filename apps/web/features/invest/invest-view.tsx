'use client';
import { TabList } from '@/components/tab-list';
import { RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import useSWR from 'swr';
import { api } from '@/lib/api';
import type { AssetAnalysis, MapDetail } from '@/lib/types';
import { AnalysisPanel } from './analysis-panel';
import { AssetHeader, AssetLoading, SectionView, useAsset } from './asset-view';
import { SeriesChart } from './charts';
import { FactsTable, MissingList, pct, ScopeNotice, SourceChips } from './common';
import { Holdings, PortfolioIssues, PortfolioLoading, PortfolioSection, usePortfolioAnalysis } from './portfolio-view';
import { ThesisTracker } from './theses';
import { UserDataImport } from './user-data';
import { ShareBasisControls, useShareRatios } from './share-basis';

function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { id: T; label: string; off?: boolean }[] }) {
  return <TabList className="tabs" role="tablist">{items.map((t) => <button key={t.id} role="tab" className="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)} style={t.off ? { opacity: 0.55 } : undefined}>{t.label}</button>)}</TabList>;
}

function AssetWorkspace({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const inv = detail.map.meta.invest;
  const [probs, setProbs] = useState<[number, number, number]>([0.25, 0.5, 0.25]);
  const { ratios: shareRatios, save: saveShareRatio, error: shareRatioError } = useShareRatios([inv.symbol, ...(inv.peers ?? [])]);
  const sharesPerUnit = shareRatios[inv.symbol.toUpperCase()];
  const { data: a, error, mutate, isValidating } = useAsset(inv.symbol, { peers: inv.peers, probs, sharesPerUnit, shareRatios });
  const [tab, setTab] = useState<string>('snapshot');
  if (!a) return <AssetLoading symbol={inv.symbol} error={error} onRetry={() => void mutate()} />;
  const noPrices = !a.sections.find((s) => s.id === 'snapshot')?.available;
  const items = [...a.sections.map((s) => ({ id: s.id, label: s.label, off: !s.available })), { id: 'ai', label: 'AI 深度分析' }, { id: 'thesis', label: '论点追踪' }, { id: 'data', label: '数据与来源' }];
  return (
    <>
      <AssetHeader a={a} />
      {noPrices && tab !== 'data' && <div className="warn-line" style={{ marginBottom: 12 }}>这个标的的行情暂时取不到（股票和 ETF 需要在「设置 → 投资数据」里配置 Tiingo、Massive 或 Alpha Vantage 的免费密钥），也可以在「数据与来源」里导入价格 CSV。</div>}
      <Tabs value={tab} onChange={setTab} items={items} />
      {tab === 'valuation' && <ShareBasisControls symbols={[inv.symbol, ...(inv.peers ?? [])]} ratios={shareRatios} onSave={saveShareRatio} error={shareRatioError} />}
      {a.sections.some((s) => s.id === tab) && <SectionView id={tab} a={a} probs={probs} setProbs={setProbs} />}
      {tab === 'ai' && <AnalysisPanel detail={detail} onDone={onRefresh} sharesPerUnit={sharesPerUnit} shareRatios={shareRatios} />}
      {tab === 'thesis' && <ThesisTracker mapId={detail.map.id} symbol={a.asset.symbol} facts={a.facts.facts} />}
      {tab === 'data' && <div className="isection"><FactsTable facts={a.facts} /><MissingList facts={a.facts} /><UserDataImport symbol={a.asset.priceSymbol} onImported={() => void mutate()} />
        <div className="icard"><h3>各数据源的尝试记录</h3><ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{Object.entries(a.attempts).map(([k, list]) => <li key={k}>{k}：{list.map((x) => `${x.provider}${x.ok ? ' ✓' : `（${x.error}）`}`).join(' → ')}</li>)}</ul>
          <button className="btn btn-xs" disabled={isValidating} onClick={() => void mutate()}><RefreshCw size={12} />重新取数</button></div></div>}
    </>
  );
}

function CompareWorkspace({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const symbols: string[] = detail.map.meta.invest.symbols ?? [];
  const { ratios: shareRatios, save: saveShareRatio, error: shareRatioError } = useShareRatios(symbols);
  const { data, error } = useSWR<AssetAnalysis[]>(['invest-compare', symbols.join(','), JSON.stringify(shareRatios)], () => Promise.all(symbols.map((s) => api('/invest/asset', { body: { symbol: s, shareRatios, sections: ['snapshot', 'fundamentals', 'valuation', 'risk'] } }))), { revalidateOnFocus: false });
  const [tab, setTab] = useState('table');
  const rows = ['1Y 收益', '3Y 年化收益', '近一年年化波动率', '历史最大回撤', '1 日 95% 历史 VaR', '市盈率（最新财年）', '市销率', '自由现金流收益率', '近 3 年营收年复合增速', '最新财年净利率', '最新财年 ROE', '净债务/EBITDA'];
  const series = useMemo(() => {
    if (!data) return [];
    const colors = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)'];
    const base = data[0].sections.find((s) => s.id === 'snapshot')?.data?.series ?? [];
    const start = base.length > 260 ? base[base.length - 260].date : base[0]?.date;
    return data.map((a, i) => {
      const s = (a.sections.find((x) => x.id === 'snapshot')?.data?.series ?? []) as { date: string; close: number }[];
      const m = new Map(s.map((p) => [p.date, p.close]));
      const b0 = s.find((p) => p.date >= start)?.close;
      return { name: a.asset.symbol, color: colors[i], points: base.filter((p: any) => p.date >= start).map((p: any) => ({ date: p.date, value: b0 && m.has(p.date) ? m.get(p.date)! / b0 - 1 : null })) };
    });
  }, [data]);
  if (!data) return <AssetLoading symbol={symbols.join('、')} error={error} />;
  return (
    <>
      <SourceChips sources={data.flatMap((a) => a.sources)} />
      <Tabs value={tab} onChange={setTab} items={[{ id: 'table', label: '并排对比' }, { id: 'ai', label: 'AI 比较分析' }, { id: 'data', label: '数据与来源' }]} />
      {tab === 'table' && (
        <div className="isection">
          <div className="icard"><SeriesChart label="近一年累计收益" series={series} percent caption={`各自数据源，截至 ${data.map((a) => `${a.asset.symbol} ${a.asOf}`).join('，')}`} /></div>
          <div className="icard"><div className="table-scroll"><table className="itable"><thead><tr><th>指标</th>{data.map((a) => <th key={a.asset.symbol} className="r">{a.asset.symbol}</th>)}</tr></thead>
            <tbody>{rows.map((l) => <tr key={l}><td>{l}</td>{data.map((a) => { const f = a.facts.facts.find((x) => x.label === l); return <td key={a.asset.symbol} className="r" title={f ? `${f.source} · ${f.asOf}` : '缺失'}>{f?.display ?? '—'}</td>; })}</tr>)}</tbody></table></div></div>
        </div>
      )}
      {tab === 'ai' && <AnalysisPanel detail={detail} onDone={onRefresh} shareRatios={shareRatios} />}
      <ShareBasisControls symbols={symbols} ratios={shareRatios} onSave={saveShareRatio} error={shareRatioError} />
      {tab === 'data' && <div className="isection">{data.map((a) => <FactsTable key={a.asset.symbol} facts={a.facts} />)}</div>}
    </>
  );
}

function PortfolioWorkspace({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const id: string = detail.map.meta.invest.portfolioId;
  const [body, setBody] = useState<Record<string, unknown>>({});
  const { data: r, error, mutate } = usePortfolioAnalysis(id, body);
  const [tab, setTab] = useState('holdings');
  const items = [{ id: 'holdings', label: '持仓' }, { id: 'composition', label: '构成' }, { id: 'risk', label: '风险' }, { id: 'stress', label: '压力测试' }, { id: 'performance', label: '收益与费用' }, { id: 'options', label: '期权' }, { id: 'whatif', label: '假设分析' }, { id: 'ai', label: 'AI 组合体检' }, { id: 'data', label: '数据与来源' }];
  return (
    <>
      {r && <div className="invest-head"><div><div className="muted small">{r.valuation.rows.some((h: any) => h.value === null) ? '已知持仓净市值' : '组合总市值'}（{r.portfolio.base}）</div><div className="invest-price">{r.facts.facts.find((f: any) => f.label === (r.valuation.rows.some((h: any) => h.value === null) ? '已知持仓净市值' : '组合总市值'))?.display ?? '无法计算'}</div>{!r.valuation.complete && <div className="invest-sub">持仓估值不完整或汇总超出可表示范围</div>}<div className="invest-sub">截至 {r.asOf} · 基准 {r.portfolio.benchmark}{r.risk ? ` · ${r.risk.complete === false ? '已纳入持仓' : '组合'}年化波动 ${pct(r.risk.volatility)}` : ''}</div></div><div className="grow" /><SourceChips sources={r.sources} /></div>}
      <Tabs value={tab} onChange={setTab} items={items} />
      {tab === 'holdings' && <Holdings portfolioId={id} onChanged={() => void mutate()} />}
      {tab !== 'holdings' && tab !== 'ai' && tab !== 'data' && (r ? <div className="isection">{tab === 'composition' && <PortfolioIssues r={r} />}<PortfolioSection id={tab} r={r} onWhatIf={(b) => setBody({ ...body, ...b })} /></div> : <PortfolioLoading error={error} onRetry={() => void mutate()} />)}
      {tab === 'ai' && <AnalysisPanel detail={detail} onDone={onRefresh} />}
      {tab === 'data' && r && <div className="isection"><FactsTable facts={r.facts} /><MissingList facts={r.facts} /></div>}
    </>
  );
}

export function InvestView({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const mode = detail.map.meta.invest?.mode;
  return (
    <div className="extra-view"><div className="invest">
      <ScopeNotice />
      {mode === 'asset' && <AssetWorkspace detail={detail} onRefresh={onRefresh} />}
      {mode === 'compare' && <CompareWorkspace detail={detail} onRefresh={onRefresh} />}
      {mode === 'portfolio' && <PortfolioWorkspace detail={detail} onRefresh={onRefresh} />}
    </div></div>
  );
}
