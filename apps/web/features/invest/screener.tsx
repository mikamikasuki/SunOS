'use client';
import { Filter } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { ShareBasisControls, useShareRatios } from './share-basis';

const presets: { label: string; filters: string }[] = [
  { label: '趋势向上但短期回调', filters: '价格相对 200 日均线 > 0\nRSI(14) < 45' },
  { label: '超卖', filters: 'RSI(14) < 30' },
  { label: '低波动', filters: '21 日波动率（年化）历史分位 < 20%' },
  { label: '估值低于历史', filters: '当前市盈率在历史中的分位 < 30%' },
  { label: '现金流好', filters: '自由现金流收益率 > 4%\n债务/股东权益 < 1' },
];

/** Screen a watchlist by any computed metric; conditions use the metric names shown in each analysis. */
export function ScreenerCard() {
  const ui = useUi();
  const [symbols, setSymbols] = useState('BTC, ETH, SOL');
  const selectedSymbols = symbols.split(/[,，\s]+/).filter(Boolean);
  const { ratios: shareRatios, save: saveShareRatio, error: shareRatioError } = useShareRatios(selectedSymbols);
  const [filters, setFilters] = useState(presets[0].filters);
  const [rows, setRows] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { setRows((await api<{ results: any[] }>('/invest/screen', { body: { symbols: selectedSymbols, filters, shareRatios } })).results); }
    catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="card card-pad col gap-10" style={{ marginBottom: 16 }}>
      <div className="strong row gap-6"><Filter size={15} />观察列表筛选</div>
      <div className="row wrap gap-6">{presets.map((p) => <button key={p.label} className="chip" onClick={() => setFilters(p.filters)}>{p.label}</button>)}</div>
      <div className="row wrap gap-10" style={{ alignItems: 'flex-start' }}>
        <input className="input" style={{ flex: '1 1 220px' }} value={symbols} onChange={(e) => setSymbols(e.target.value)} placeholder="代码，逗号分隔（最多 25 个）" aria-label="观察列表" />
        <textarea className="input" style={{ flex: '2 1 300px' }} rows={2} value={filters} onChange={(e) => setFilters(e.target.value)} aria-label="筛选条件" placeholder="每行一条：指标 运算符 数值" />
        <button className="btn btn-primary" disabled={busy} onClick={run}>{busy ? <Spinner /> : null}筛选</button>
      </div>
      <p className="tiny faint" style={{ margin: 0 }}>指标名与分析台「数据与来源」里的名称一致；百分比指标直接写数字或带 %。想每天自动筛选，可以用流程里的「观察列表筛选」模板。</p>
      <ShareBasisControls symbols={selectedSymbols} ratios={shareRatios} onSave={saveShareRatio} error={shareRatioError} />
      {rows && (
        <div className="table-scroll"><table className="itable"><thead><tr><th>代码</th><th>结果</th><th>条件</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.symbol} className={r.pass ? '' : 'dim'}><td>{r.symbol}</td><td className={r.pass ? 'check-ok' : ''}>{r.error ? '数据不可用' : r.pass ? '符合' : '不符合'}</td><td className="small">{r.error ?? r.checks.map((c: any) => `${c.label} ${c.display ?? '缺失'}${c.ok === null ? '' : c.ok ? ' ✓' : ' ✗'}`).join('；')}</td></tr>)}</tbody></table></div>
      )}
    </div>
  );
}
