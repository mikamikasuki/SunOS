'use client';
import { useState } from 'react';
import { api, useApi } from '@/lib/api';

export function useShareRatios(symbols: string[]) {
  const { data, error, mutate } = useApi<Record<string, number>>('/invest/share-ratios');
  const [saveError, setSaveError] = useState('');
  const selected = [...new Set(symbols.map((symbol) => symbol.trim().toUpperCase()))];
  const ratios: Record<string, number> = Object.fromEntries(selected.filter((symbol) => data?.[symbol] !== undefined).map((symbol) => [symbol, data![symbol]]));
  const save = async (symbol: string, value: number) => {
    if (!Number.isFinite(value) || value <= 0) return;
    setSaveError('');
    try {
      const result = await api<{ symbol: string; sharesPerUnit: number }>('/invest/share-ratios', { method: 'PUT', body: { symbol, sharesPerUnit: value } });
      await mutate((current) => ({ ...current, [result.symbol]: result.sharesPerUnit }), { revalidate: false });
    } catch (e) { setSaveError((e as Error).message); }
  };
  return { ratios, save, error: saveError || (error as Error | undefined)?.message || '' };
}

export function ShareBasisControls({ symbols, ratios, onSave, error }: { symbols: string[]; ratios: Record<string, number>; onSave: (symbol: string, value: number) => void | Promise<void>; error?: string }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string[]>([]);
  return <details className="icard"><summary>股本与上市份额换算</summary>
    {error && <p role="alert">{error}</p>}
    <p className="small muted">每份上市证券对应多少普通股：普通股填1，ADR/ADS按发行文件中的实际比例填写。设置会保存在本机应用中，供分析和自动论点检查使用。</p>
    {[...new Set(symbols.map((symbol) => symbol.trim().toUpperCase()))].map((symbol) => {
      const draft = drafts[symbol] ?? (ratios[symbol] === undefined ? '' : String(ratios[symbol]));
      const value = Number(draft);
      return <div className="row gap-8" key={symbol}><label className="small">{symbol}<input className="input" type="number" min={0} step="any" value={draft} onChange={(event) => setDrafts({ ...drafts, [symbol]: event.target.value })} /></label><button className="btn btn-sm" disabled={pending.includes(symbol) || !Number.isFinite(value) || value <= 0 || value === ratios[symbol]} onClick={async () => { setPending((current) => [...current, symbol]); try { await onSave(symbol, value); } finally { setPending((current) => current.filter((item) => item !== symbol)); } }}>使用此口径</button></div>;
    })}
  </details>;
}
