'use client';
import { ArrowDownToLine, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field, Markdown, Segmented, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import type { MapDetail, MapNode } from '@/lib/types';
import { ScopeNotice } from './common';
import { useShareRatios } from './share-basis';

const examples = ['AAPL', 'NVDA', 'SPY', 'QQQ', 'TLT', 'BTC', 'ETH', 'EUR/USD', 'USD/JPY', '黄金', 'US10Y', 'O'];

/** Create an investment map: a single asset, a comparison, or a portfolio (new or existing). */
export function InvestCreate({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const ui = useUi();
  const [mode, setMode] = useState<'asset' | 'compare' | 'portfolio'>('asset');
  const [symbol, setSymbol] = useState('');
  const [peers, setPeers] = useState('');
  const [symbols, setSymbols] = useState('');
  const [pfName, setPfName] = useState('我的组合');
  const [pfId, setPfId] = useState('');
  const [busy, setBusy] = useState(false);
  const { data: portfolios } = useApi<{ items: { id: string; name: string; holdings: number; mapId: string | null }[] }>(mode === 'portfolio' ? '/invest/portfolios' : null);
  const list = (s: string) => s.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
  const submit = async () => {
    setBusy(true);
    try {
      let body: Record<string, unknown>;
      if (mode === 'asset') { if (!symbol.trim()) throw new Error('填写标的代码'); body = { mode, symbol: symbol.trim(), peers: list(peers) }; }
      else if (mode === 'compare') { const s = list(symbols); if (s.length < 2 || s.length > 5) throw new Error('填写 2–5 个代码'); body = { mode, symbols: s }; }
      else {
        let id = pfId;
        if (!id) id = (await api<{ id: string }>('/invest/portfolios', { body: { name: pfName.trim() || '我的组合' } })).id;
        const existing = portfolios?.items.find((p) => p.id === id)?.mapId;
        if (existing) { onClose(); router.push(`/maps/${existing}`); return; }
        body = { mode, portfolioId: id };
      }
      const r = await api<MapDetail>('/invest/maps', { body });
      await invalidate('/maps');
      onClose();
      router.push(`/maps/${r.map.id}`);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="col gap-12">
      <ScopeNotice force />
      <Segmented value={mode} onChange={setMode} options={[{ value: 'asset', label: '单个标的' }, { value: 'compare', label: '多标的对比' }, { value: 'portfolio', label: '我的组合' }]} />
      {mode === 'asset' && <>
        <Field label="标的代码" help="美股、ETF、加密资产、外汇、商品（用 ETF 代理）、美债期限（US2Y、US10Y）都可以"><input className="input" autoFocus value={symbol} onChange={(e) => setSymbol(e.target.value)} placeholder="例如 AAPL" onKeyDown={(e) => e.key === 'Enter' && submit()} /></Field>
        <div className="row wrap gap-6">{examples.map((x) => <button key={x} className="chip" onClick={() => setSymbol(x)}>{x}</button>)}</div>
        <Field label="同行（可空）" help="2–5 个同行代码，用于估值倍数对比"><input className="input" value={peers} onChange={(e) => setPeers(e.target.value)} placeholder="例如 MSFT, GOOGL" /></Field>
      </>}
      {mode === 'compare' && <Field label="代码" help="2–5 个，逗号分隔"><input className="input" autoFocus value={symbols} onChange={(e) => setSymbols(e.target.value)} placeholder="例如 VOO, QQQ, VXUS" /></Field>}
      {mode === 'portfolio' && <>
        <Field label="组合">
          <select className="input" value={pfId} onChange={(e) => setPfId(e.target.value)}>
            <option value="">新建一个组合</option>{portfolios?.items.map((p) => <option key={p.id} value={p.id}>{p.name}（{p.holdings} 个持仓）</option>)}
          </select>
        </Field>
        {!pfId && <Field label="组合名称"><input className="input" value={pfName} onChange={(e) => setPfName(e.target.value)} /></Field>}
        <p className="tiny faint" style={{ margin: 0 }}>创建后在「持仓」里手动添加或导入券商导出的 CSV。持仓只保存在本机；发给 AI 时默认只发权重，不发金额。</p>
      </>}
      <div className="row gap-8" style={{ justifyContent: 'flex-end' }}><button className="btn btn-ghost" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? <Spinner /> : null}创建</button></div>
    </div>
  );
}

/** Side panel for an investment map node: its content and a grounded "push deeper" action. */
export function InvestNodePanel({ detail, node, onClose, onChanged }: { detail: MapDetail; node: MapNode; onClose: () => void; onChanged: () => void }) {
  const ui = useUi();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const inv = detail.map.meta.invest;
  const { ratios: shareRatios } = useShareRatios([...(inv?.symbol ? [inv.symbol] : []), ...(inv?.symbols ?? []), ...(inv?.peers ?? []), ...(node.kind === 'asset' ? [node.title] : [])]);
  const children = detail.nodes.filter((n) => n.parentId === node.id);
  const deepen = async () => {
    setBusy(true);
    try { const r = await api(`/invest/maps/${detail.map.id}/nodes/${node.id}/deepen`, { body: { question: q || undefined, shareRatios } }); setResult(r.result); setQ(''); onChanged(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const md = (node.data.markdown as string | undefined) ?? node.summary;
  return (
    <aside className="node-panel" style={{ padding: 16, gap: 12, overflowY: 'auto' }}>
      <div className="row between"><b>{node.title}</b><button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="关闭"><X /></button></div>
      {md ? <Markdown className="prose">{md}</Markdown> : <p className="small muted">这个节点还没有内容。</p>}
      {node.data.ok === false && <p className="tiny check-bad">⚠ 部分数字未通过来源检查</p>}
      {children.length > 0 && <div className="small"><div className="strong">下一层</div><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{children.map((c) => <li key={c.id}>{c.title}</li>)}</ul></div>}
      <div className="col gap-6">
        <textarea className="input" rows={2} placeholder="想在这个点上深入什么？例如：毛利率下降是一次性的吗？" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={deepen}>{busy ? <Spinner /> : <ArrowDownToLine />}深入分析这个节点</button>
        <p className="tiny faint" style={{ margin: 0 }}>会重新取数并计算，再由对应角色只用这些数字写分析，结果作为子节点加到地图上。</p>
      </div>
      {result && <div className="role-card"><div className="role-head"><b>{result.label}</b>{result.ok ? <span className="tiny check-ok">✓ 来源检查通过</span> : <span className="tiny check-bad">⚠ 未完全通过</span>}</div><Markdown className="prose">{result.text}</Markdown></div>}
    </aside>
  );
}
