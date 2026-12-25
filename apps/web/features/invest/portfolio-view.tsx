'use client';
import { AlertTriangle, FileUp, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import useSWR from 'swr';
import { Empty, Skeleton, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, useApi } from '@/lib/api';
import { Heatmap, HBars, SeriesChart } from './charts';
import { FactsTable, MissingList, num, pct, SourceChips, StatGrid, tone } from './common';

const classLabel: Record<string, string> = { stock: '股票', etf: 'ETF', fund: '基金', bond: '债券', reit: 'REIT', crypto: '加密', commodity: '商品', fx: '外汇', cash: '现金', option: '期权' };

export function usePortfolioAnalysis(id: string | null, body: Record<string, unknown> = {}) {
  return useSWR<any>(id ? ['invest-portfolio', id, JSON.stringify(body)] : null, () => api(`/invest/portfolios/${id}/analyze`, { body }), { revalidateOnFocus: false, keepPreviousData: false, shouldRetryOnError: false });
}

export function Holdings({ portfolioId, onChanged }: { portfolioId: string; onChanged: () => void }) {
  const ui = useUi();
  const { data, mutate } = useApi<{ portfolio: any; holdings: any[] }>(`/invest/portfolios/${portfolioId}`);
  const [form, setForm] = useState({ symbol: '', quantity: '', costBasis: '', assetClass: 'stock', currency: 'USD', account: '', expenseRatio: '' });
  const [csv, setCsv] = useState<string | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!form.symbol || !Number(form.quantity)) return ui.toast('填写代码和数量');
    try {
      await api(`/invest/portfolios/${portfolioId}/holdings`, { body: { symbol: form.symbol, quantity: Number(form.quantity), costBasis: form.costBasis ? Number(form.costBasis) : null, assetClass: form.assetClass, currency: form.currency, account: form.account, meta: form.expenseRatio ? { expenseRatio: Number(form.expenseRatio) / 100 } : {} } });
      setForm({ ...form, symbol: '', quantity: '', costBasis: '', expenseRatio: '' }); await mutate(); onChanged();
    } catch (e) { ui.error(e); }
  };
  // Holdings were removed on one click with no error shown; deleting one now asks first and reports failures.
  const remove = async (h: { id: string; symbol: string; quantity: number | string }) => {
    if (!(await ui.confirm({ title: `删除持仓「${h.symbol}」？`, message: `数量 ${h.quantity}。删除后组合分析不再计入这笔持仓。`, danger: true, confirmLabel: '删除' }))) return;
    try { await api(`/invest/holdings/${h.id}`, { method: 'DELETE' }); await mutate(); onChanged(); } catch (e) { ui.error(e); }
  };
  const readFile = async (f: File) => { const t = await f.text(); setCsv(t); await runPreview(t); };
  const runPreview = async (t: string) => { setBusy(true); try { setPreview(await api(`/invest/portfolios/${portfolioId}/import`, { body: { csv: t } })); } catch (e) { ui.error(e); } finally { setBusy(false); } };
  const commit = async (replace: boolean) => { setBusy(true); try { const r = await api(`/invest/portfolios/${portfolioId}/import`, { body: { csv, commit: true, replace } }); ui.toast(`已导入 ${r.imported} 个持仓`); setCsv(null); setPreview(null); await mutate(); onChanged(); } catch (e) { ui.error(e); } finally { setBusy(false); } };

  return (
    <div className="isection">
      <div className="icard">
        <div className="row between wrap gap-8"><h3>持仓（{data?.holdings.length ?? 0}）</h3>
          <label className="btn btn-sm"><FileUp />导入 CSV<input type="file" accept=".csv,.txt,text/csv" hidden onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0])} /></label></div>
        <p className="tiny faint" style={{ margin: 0 }}>支持富达、嘉信、先锋、盈透和富途/老虎等常见导出格式，以及自己整理的表格（至少需要代码和数量两列）。持仓只保存在本机。</p>
        {preview && (
          <div className="icard" style={{ background: 'var(--bg-subtle)' }}>
            <div className="small">识别为 <b>{preview.format}</b> 格式，{preview.rows} 行持仓（合并同一账户同一代码后 {preview.merged} 个），列对应：{Object.entries(preview.columns).map(([k, v]) => `${k}=${v}`).join('，')}</div>
            {preview.issues.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{preview.issues.slice(0, 20).map((i: any, k: number) => <li key={k} className={i.level === 'error' ? 'down' : 'check-bad'}>第 {i.row} 行：{i.message}</li>)}</ul>}
            <div className="table-scroll"><table className="itable"><thead><tr><th>账户</th><th>代码</th><th>类别</th><th className="r">数量</th><th className="r">价格</th><th className="r">市值</th><th className="r">乘数</th><th className="r">成本</th><th>币种</th></tr></thead>
              <tbody>{preview.holdings.slice(0, 30).map((h: any) => <tr key={h.row}><td>{h.account}</td><td>{h.symbol}</td><td>{classLabel[h.assetClass] ?? h.assetClass}</td><td className="r">{h.quantity}</td><td className="r">{h.price ?? '—'}</td><td className="r">{h.marketValue ?? '—'}</td><td className="r">{h.multiplier ?? '—'}</td><td className="r">{h.costBasis ?? '—'}</td><td>{h.currency}</td></tr>)}</tbody></table></div>
            <div className="row gap-8"><button className="btn btn-primary btn-sm" disabled={busy || !preview.rows || preview.issues.some((i: any) => i.level === 'error')} onClick={() => commit(false)}>追加到组合</button><button className="btn btn-sm" disabled={busy || !preview.rows || preview.issues.some((i: any) => i.level === 'error')} onClick={() => commit(true)}>替换现有持仓</button><button className="btn btn-ghost btn-sm" onClick={() => { setPreview(null); setCsv(null); }}>取消</button></div>
          </div>
        )}
        <div className="holding-form">
          <input className="input input-sm" placeholder="代码（AAPL、BTC、VOO）" value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })} />
          <input className="input input-sm" type="number" placeholder="数量" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
          <input className="input input-sm" type="number" placeholder="总成本（可空）" value={form.costBasis} onChange={(e) => setForm({ ...form, costBasis: e.target.value })} />
          <select className="input input-sm" value={form.assetClass} onChange={(e) => setForm({ ...form, assetClass: e.target.value })}>{Object.entries(classLabel).filter(([k]) => k !== 'option').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <input className="input input-sm" placeholder="币种" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} />
          <input className="input input-sm" placeholder="账户（可空）" value={form.account} onChange={(e) => setForm({ ...form, account: e.target.value })} />
          <input className="input input-sm" type="number" placeholder="费率 %（基金，可空）" value={form.expenseRatio} onChange={(e) => setForm({ ...form, expenseRatio: e.target.value })} />
          <button className="btn btn-sm" onClick={add}><Plus />添加</button>
        </div>
        {data?.holdings.length ? (
          <div className="table-scroll"><table className="itable"><thead><tr><th>账户</th><th>代码</th><th>类别</th><th className="r">数量</th><th className="r">总成本</th><th>币种</th><th /></tr></thead>
            <tbody>{data.holdings.map((h) => <tr key={h.id}><td>{h.account || '—'}</td><td>{h.symbol}{h.option_type ? ` · ${h.option_type === 'call' ? '看涨' : '看跌'} ${h.strike} ${h.expiry}` : ''}</td><td>{classLabel[h.asset_class] ?? h.asset_class}</td><td className="r">{h.quantity}</td><td className="r">{h.cost_basis === null ? '—' : `${num(Number(h.cost_basis), 0)} ${h.currency}`}</td><td>{h.currency}</td><td><button className="btn btn-ghost btn-icon btn-xs" onClick={() => void remove(h)} aria-label={`删除持仓 ${h.symbol}`}><Trash2 size={13} /></button></td></tr>)}</tbody></table></div>
        ) : !preview && <Empty compact title="还没有持仓">手动添加，或导入券商导出的持仓 CSV。</Empty>}
      </div>
    </div>
  );
}

export function PortfolioSection({ id, r, onWhatIf }: { id: string; r: any; onWhatIf: (body: Record<string, unknown>) => void }) {
  const facts = r.facts;
  const by = (s: string) => facts.facts.filter((f: any) => f.section === s);
  const [target, setTarget] = useState<Record<string, string>>({});
  const [shock, setShock] = useState({ equity: '-20', rates: '1', fx: '-10', crypto: '-40' });
  if (id === 'composition') {
    const c = r.composition;
    return (
      <div className="isection">
        <div className="icard"><h3>概况</h3><StatGrid facts={by('composition')} match={(f: any) => !/权重$|市值$|占比$|汇率$/.test(f.label) || /最大单一|前五大/.test(f.label)} /></div>
        <div className="icard"><h3>持仓</h3>
          <div className="table-scroll"><table className="itable"><thead><tr><th>代码</th><th>类别</th><th>行业</th><th>地区</th><th className="r">市值</th><th className="r">权重</th><th className="r">浮动盈亏</th><th>价格来源</th></tr></thead>
            <tbody>{[...r.valuation.rows].sort((a: any, b: any) => (b.weight ?? -1) - (a.weight ?? -1)).map((h: any) => <tr key={h.id}><td>{h.symbol}</td><td>{classLabel[h.assetClass] ?? h.assetClass}</td><td>{h.sector ?? '—'}</td><td>{h.region ?? '—'}</td><td className="r">{h.value === null ? '缺失' : `${num(h.value, 0)} ${r.portfolio.base}`}</td><td className="r">{pct(h.weight)}</td><td className={`r ${tone(h.gain)}`}>{h.gain === null ? '—' : `${num(h.gain, 0)} ${r.portfolio.base}`}</td><td className="faint">{h.priceSource}</td></tr>)}</tbody></table></div>
        </div>
        <div className="igrid">
          {(['byClass', 'bySector', 'byRegion', 'byCcy', 'byStyle', 'byAccount'] as const).map((k) => c[k].length > 0 && <div key={k} className="icard"><HBars label={{ byClass: '资产类别', bySector: '行业', byRegion: '地区', byCcy: '币种', byStyle: '风格', byAccount: '账户' }[k]} items={c[k].map((x: any) => ({ label: classLabel[x.name] ?? x.name, value: x.weight, hint: `${x.count} 个持仓` }))} /></div>)}
        </div>
      </div>
    );
  }
  if (id === 'risk') {
    const k = r.risk;
    if (!k) return <div className="warn-line">基于净值的风险指标不可用。<MissingList facts={facts} section="risk" /></div>;
    return (
      <div className="isection">
        {k.complete === false && <div className="warn-line">历史风险仅覆盖有行情及汇率的非现金、非期权持仓，并按这部分持仓重新计算权重；不代表完整组合。未纳入：{k.excluded.map((h: any) => h.symbol).join('、')}。</div>}
        <div className="icard"><h3>组合风险</h3><StatGrid facts={by('risk')} match={(f: any) => !/风险贡献|年化波动率$|^相关系数·/.test(f.label) || f.label === '组合年化波动率'} /></div>
        <div className="icard"><SeriesChart label="按当前权重回看的历史净值" series={[{ name: '已纳入持仓', color: 'var(--series-1)', points: k.dates.map((d: string, i: number) => ({ date: d, value: k.equity[i + 1] ?? null })) }]} format={(v) => v.toFixed(2)} caption={`按已纳入持仓的归一化权重在观测日再平衡，以${r.portfolio.base}计价；按每年${k.periods ?? 252}个区间近似年化。缺失的行情和汇率沿用最近已知值，末尾可能陈旧；观测区间长短可能不同，不是实际收益。`} /></div>
        {k.carry?.some((item: any) => item.price || item.fx) && <div className="icard"><details><summary>查看风险计算中沿用的行情和汇率</summary>
          <p className="tiny faint">只统计风险曲线使用的观测日；沿用可能是休市，也可能是缺失或陈旧报价，不能证明数据完整。</p>
          {k.carry.map((item: any, i: number) => (item.price || item.fx) && <div className="small" key={`${item.symbol}-${item.currency}-${i}`}><b>{item.symbol}</b>{item.price && `：行情最长沿用 ${item.price.days} 天（${item.price.observed} 用于 ${item.price.used}）`}{item.fx && `；${item.currency}/${r.portfolio.base} 汇率最长沿用 ${item.fx.days} 天（${item.fx.observed} 用于 ${item.fx.used}）`}</div>)}
        </details></div>}
        <div className="igrid">
          <div className="icard"><HBars label="风险贡献 vs 权重" items={k.contributions.flatMap((c: any) => [{ label: `${c.symbol} 风险`, value: c.share }, { label: `${c.symbol} 权重`, value: c.weight }])} caption="风险贡献远高于权重的持仓，是组合波动的主要来源" /></div>
          <div className="icard"><Heatmap label="相关系数矩阵（观测区间收益）" rows={k.correlation.labels} cols={k.correlation.labels} values={k.correlation.matrix} range={1} caption="蓝色为正相关，红色为负相关；观测区间长短可能不同" /></div>
        </div>
        <MissingList facts={facts} section="risk" />
      </div>
    );
  }
  if (id === 'stress') {
    const s = r.stress;
    return (
      <div className="isection">
        <div className="icard"><h3>历史情景</h3>
          <table className="itable"><thead><tr><th>情景</th><th>区间</th><th className="r">已覆盖部分影响</th><th className="r">总绝对敞口覆盖</th></tr></thead>
            <tbody>{s.episodes.map((e: any) => <tr key={e.id} className={e.coverageUnknown || e.coveredWeight < 0.5 ? 'dim' : ''}><td>{e.label}</td><td className="faint">{e.from} ~ {e.to}</td><td className={`r ${tone(e.impact)}`}>{e.coverageUnknown || e.coveredWeight < 0.5 ? '数据不足' : pct(e.impact)}</td><td className="r">{e.coverageUnknown ? '未知' : pct(e.coveredWeight, 0)}</td></tr>)}</tbody></table><p className="tiny faint">边界采用此前最近报价和汇率；覆盖不代表期间没有停牌、陈旧报价或汇率缺口。组合影响不含未覆盖持仓。</p>
          {s.episodes.some((e: any) => e.boundarySources?.length) && <details><summary className="small">查看情景边界数据来源</summary>{s.episodes.filter((e: any) => e.boundarySources?.length).map((e: any) => <div key={e.id} className="small"><b>{e.label}</b>{e.boundarySources.map((source: any, i: number) => <div key={i}>{source.symbol}：行情 {source.priceSource}（{source.priceFrom}、{source.priceTo}）{source.fxSource && `；${source.currency}/${r.portfolio.base} 汇率 ${source.fxSource}（${source.fxFrom}、${source.fxTo}）`}</div>)}</div>)}</details>}</div>
        {s.worstWindows?.length > 0 && <div className="icard"><h3>可用历史中的最差 20 个观测区间</h3>
          <table className="itable"><tbody>{s.worstWindows.map((w: any) => <tr key={w.to}><td>{w.from} 至 {w.to}</td><td className="r down">{pct(w.ret)}</td></tr>)}</tbody></table>
          <p className="tiny faint" style={{ margin: 0 }}>按纳入历史风险的持仓及其归一化权重回看，不包含其他持仓和当时实际的持仓变化。</p></div>}
        <div className="icard"><h3>自定义冲击</h3>
          <div className="row wrap gap-8">{(['equity', 'rates', 'fx', 'crypto'] as const).map((k) => <label key={k} className="small row gap-6">{{ equity: '股市 %', rates: '利率（百分点）', fx: '外币 %', crypto: '加密 %' }[k]}<input className="input input-sm" style={{ width: 70 }} value={shock[k]} onChange={(e) => setShock({ ...shock, [k]: e.target.value })} /></label>)}
            <button className="btn btn-sm" onClick={() => onWhatIf({ shocks: [{ equity: Number(shock.equity) / 100, rates: Number(shock.rates) / 100, fx: Number(shock.fx) / 100, crypto: Number(shock.crypto) / 100 }, { equity: Number(shock.equity) / 100 }, { rates: Number(shock.rates) / 100 }, { fx: Number(shock.fx) / 100 }] })}>计算</button></div>
          <table className="itable"><tbody>{s.shocks.map((x: any) => <tr key={x.label}><td>{x.label}{x.impact == null ? '' : x.complete === false ? '（已覆盖部分）' : ''}</td><td className={`r ${tone(x.impact)}`}>{x.impact == null ? '无法计算' : pct(x.impact)}</td></tr>)}</tbody></table>
          <p className="tiny faint" style={{ margin: 0 }}>股票按各自对基准的 beta 放大股市冲击；债券基金按对 10 年期收益率回归出的经验久期计算利率冲击；非本币持仓承受汇率冲击。</p>
        </div>
        <MissingList facts={facts} section="stress" />
      </div>
    );
  }
  if (id === 'performance') {
    const p = r.performance;
    return (
      <div className="isection">
        <div className="icard"><h3>收益、收入与费用</h3><StatGrid facts={by('performance')} match={(f: any) => !/^.+ 1Y 收益贡献|浮动盈亏比例$/.test(f.label) || /组合|超额/.test(f.label)} /></div>
        <div className="icard"><HBars label="近一年收益贡献（按当前权重回看）" items={p.contributions.filter((c: any) => c.contribution !== null).map((c: any) => ({ label: c.label, value: c.contribution }))} format={(v) => `${(v * 100).toFixed(2)} 个百分点`} /></div>
        <MissingList facts={facts} section="performance" />
      </div>
    );
  }
  if (id === 'options') {
    if (!r.options.length) return <div className="isection"><Empty compact title={r.valuation.rows.some((h: any) => h.assetClass === 'option') ? '暂时无法计算期权分析' : '组合里没有期权持仓'}>导入或添加期权持仓后，这里会汇总希腊值、到期分布和最坏情景。</Empty><MissingList facts={facts} section="options" /></div>;
    return (
      <div className="isection">
        <div className="icard"><h3>期权汇总</h3><StatGrid facts={by('options')} /><p className="tiny faint">最差即时盈亏比较各标的同时同幅上涨或下跌的七个情景；情景金额相对当前模型价计算。</p></div>
        {r.options.map((o: any) => <div key={o.symbol} className="icard"><h3>{o.symbol}（标的 {num(o.S)}，按持仓币种 {o.underlyingCurrency} 计算，IV {pct(o.iv)}{o.ivAssumed ? '，按实现波动率估算' : ''}）</h3>
          <div className="table-scroll"><table className="itable"><thead><tr><th>天数 \ 标的</th>{o.grid[0].row.map((c: any) => <th key={c.move} className="r">{c.move >= 0 ? '+' : ''}{Math.round(c.move * 100)}%</th>)}</tr></thead>
            <tbody>{o.grid.map((g: any) => <tr key={g.days}><td>{g.days} 天后</td>{g.row.map((c: any) => <td key={c.move} className={`r ${tone(c.pnl)}`}>{num(c.pnl, 0)} {o.currency}</td>)}</tr>)}</tbody></table></div></div>)}
        <MissingList facts={facts} section="options" />
      </div>
    );
  }
  if (id === 'whatif') {
    const rows = (r.risk?.contributions ?? []) as any[];
    const symbolWeights = new Map<string, number>();
    for (const row of rows) symbolWeights.set(row.symbol, (symbolWeights.get(row.symbol) ?? 0) + row.weight);
    const targetRows = [...symbolWeights].map(([symbol, weight]) => ({ symbol, weight }));
    return (
      <div className="isection">
        {r.risk?.complete === false && <div className="warn-line">以下历史风险、参考配置和目标权重只针对纳入风险计算的持仓，不代表完整组合。</div>}
        <div className="icard"><h3>假设分析</h3><StatGrid facts={by('whatif')} /></div>
        {r.references?.length > 0 && <div className="icard"><h3>参考配置（同一段历史）</h3>
          <p className="tiny faint" style={{ margin: 0 }}>风险平价让每个持仓对组合波动的贡献相等；最小方差在只做多、单个不超过 40% 的条件下让历史波动最低。它们只说明同一组资产换一种权重时历史风险会怎样，不代表未来，也不是建议。</p>
          <div className="table-scroll"><table className="itable"><thead><tr><th>配置</th><th className="r">年化波动</th><th className="r">最大回撤</th><th className="r">1 日 95% VaR</th>{r.references[0].weights.map((x: any) => <th key={x.symbol} className="r">{x.symbol}</th>)}</tr></thead>
            <tbody>
              {r.risk && <tr className="dim"><td>当前</td><td className="r">{pct(r.risk.volatility)}</td><td className="r">{pct(r.risk.maxDrawdown)}</td><td className="r">{pct(r.risk.var95.var)}</td>{r.risk.contributions.map((c: any) => <td key={c.symbol} className="r">{pct(c.weight)}</td>)}</tr>}
              {r.references.map((ref: any) => <tr key={ref.name}><td>{ref.name}</td><td className="r">{pct(ref.volatility)}</td><td className="r">{pct(ref.maxDrawdown)}</td><td className="r">{pct(ref.var95)}</td>{ref.weights.map((x: any) => <td key={x.symbol} className="r">{pct(x.weight)}</td>)}</tr>)}
            </tbody></table></div></div>}
        {rows.length > 1 && <div className="icard"><h3>试一个目标权重</h3>
          <div className="holding-form">{targetRows.map((c) => <label key={c.symbol} className="small">{c.symbol}（现 {pct(c.weight)}）<input className="input input-sm" placeholder="目标 %" value={target[c.symbol] ?? ''} onChange={(e) => setTarget({ ...target, [c.symbol]: e.target.value })} /></label>)}</div>
          <div><button className="btn btn-sm" onClick={() => onWhatIf({ target: Object.fromEntries(targetRows.map((c) => [c.symbol, target[c.symbol] === undefined || target[c.symbol] === '' ? c.weight * 100 : Number(target[c.symbol])])) })}>计算调整后的风险</button></div>
          {r.whatIf && <table className="itable"><thead><tr><th /><th className="r">调整前</th><th className="r">调整后</th></tr></thead><tbody>
            <tr><td>年化波动率</td><td className="r">{pct(r.whatIf.before.volatility)}</td><td className="r">{pct(r.whatIf.after.volatility)}</td></tr>
            <tr><td>1 日 95% VaR</td><td className="r">{pct(r.whatIf.before.var95)}</td><td className="r">{pct(r.whatIf.after.var95)}</td></tr>
            <tr><td>最大回撤（回看）</td><td className="r">{pct(r.whatIf.before.maxDrawdown)}</td><td className="r">{pct(r.whatIf.after.maxDrawdown)}</td></tr>
            <tr><td>换手率 / 估算成本</td><td className="r" colSpan={2}>{pct(r.whatIf.turnover)} / {num(r.whatIf.estimatedCost, 0)} {r.portfolio.base}</td></tr></tbody></table>}
        </div>}
        <MissingList facts={facts} section="whatif" />
      </div>
    );
  }
  return null;
}

export function PortfolioIssues({ r }: { r: any }) {
  if (!r.issues.length) return null;
  const f = (l: string) => r.facts.facts.find((x: any) => x.label === l);
  return (
    <div className="icard">
      <h3 className="row gap-6"><AlertTriangle size={14} />最值得关注的问题</h3>
      <ol style={{ margin: 0, paddingLeft: 18 }} className="small">{r.issues.slice(0, 3).map((i: any) => <li key={i.code} style={{ marginBottom: 4 }}><b>{i.title}</b>：{i.facts.map((l: string) => f(l)).filter(Boolean).map((x: any) => `${x.label} ${x.display}`).join('；')}</li>)}</ol>
    </div>
  );
}

export function PortfolioLoading({ error, onRetry }: { error?: Error; onRetry: () => void }) {
  if (error) return <div className="isection"><div className="warn-line">{error.message}</div><button className="btn btn-sm" onClick={onRetry}><RefreshCw />重试</button></div>;
  return <div className="isection"><p className="small muted">正在取每个持仓的行情和汇率并计算风险…<Spinner /></p><Skeleton height={200} /></div>;
}

export { FactsTable, SourceChips };
