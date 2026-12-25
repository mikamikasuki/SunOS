'use client';
import { FileUp, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useUi } from '@/components/ui/toast';
import { api, useApi } from '@/lib/api';

/** Import a price history or option chain CSV for a symbol; imported data takes priority over online sources. */
export function UserDataImport({ symbol, onImported }: { symbol: string; onImported: () => void }) {
  const ui = useUi();
  const { data, mutate } = useApi<{ items: { id: string; kind: string; symbol: string; label: string; asOf: string | null; rows: number | null }[] }>('/invest/user-data');
  const [kind, setKind] = useState<'prices' | 'chain'>('prices');
  const [busy, setBusy] = useState(false);
  const [importWarning, setImportWarning] = useState<string | null>(null);
  const [history, setHistory] = useState<{ id: string; raw: string; version: string; revisions: { id: string; createdAt: string; asOf: string | null }[]; issues: { row: number; message: string }[] } | null>(null);
  const [draft, setDraft] = useState('');
  const openHistory = async (id: string) => {
    try {
      const h = await api(`/invest/user-data/${id}/history`);
      setHistory({ id, ...h }); setDraft(h.raw);
    } catch (e) { ui.error(e); }
  };
  const download = (raw: string) => {
    const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = 'price-history.json'; a.click(); URL.revokeObjectURL(url);
  };
  const saveHistory = async (revisionId?: string) => {
    if (!history) return;
    setBusy(true);
    try {
      await api(`/invest/user-data/${history.id}/history`, { body: { version: history.version, ...(revisionId ? { revisionId } : { raw: draft }) } });
      ui.toast(revisionId ? '已恢复历史版本，替换前的数据已保留' : '已保存修正，原数据已保留为历史版本');
      await mutate(); onImported(); await openHistory(history.id);
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const upload = async (f: File) => {
    setBusy(true);
    try {
      const r = await api('/invest/user-data', { body: { kind, symbol, csv: await f.text(), label: f.name } });
      setImportWarning(r.warning ?? null);
      ui.toast(`已导入 ${r.rows} 行，数据截至 ${r.asOf}`);
      await mutate(); onImported();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const mine = (data?.items ?? []).filter((x) => x.symbol.toUpperCase().replace('-USD', '') === symbol.toUpperCase().replace('-USD', ''));
  return (
    <div className="icard">
      <h3>导入自己的数据</h3>
      {importWarning && <p role="status">{importWarning}</p>}
      <p className="small muted" style={{ margin: 0 }}>没有行情密钥，或想用券商导出的数据时，可以导入 CSV。导入的数据优先于在线数据源，并在每个数字的来源里标明「用户导入」。价格历史按日期合并，同日采用新文件的数据；价格文件需要 Date/日期 和 Close/收盘 列。期权链需要类型、行权价、到期日，可选 bid、ask、last、IV、成交量、持仓。</p>
      <div className="row wrap gap-8">
        <select className="input input-sm" style={{ width: 140 }} value={kind} onChange={(e) => setKind(e.target.value as 'prices' | 'chain')} aria-label="数据类型"><option value="prices">价格历史</option><option value="chain">期权链</option></select>
        <label className={`btn btn-sm${busy ? ' disabled' : ''}`}><FileUp />选择 CSV<input type="file" accept=".csv,.txt,text/csv" hidden disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} /></label>
      </div>
      {mine.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>{mine.map((x) => <li key={x.id} className="row gap-8">{x.kind === 'prices' ? '价格历史' : '期权链'} · {x.label || '未命名'} · {x.rows === null ? '数据格式异常，行数未知' : `${x.rows} 行`} · 截至 {x.asOf ?? '未知'}{x.kind === 'prices' && <button className="btn btn-sm" onClick={() => openHistory(x.id)}>检查历史</button>}<button className="btn btn-ghost btn-icon btn-xs" onClick={async () => { await api(`/invest/user-data/${x.id}`, { method: 'DELETE' }); await mutate(); onImported(); }} aria-label="删除导入的数据"><Trash2 size={12} /></button></li>)}</ul>}
      {history && <div className="stack gap-8">
        <h4>检查和修正价格历史</h4>
        <p className="small muted">原始 JSON 保留全部记录；检查重复日期或无效记录后可编辑保存。每次保存或恢复都会保留替换前的版本。其他操作修改历史后，需要重新打开。</p>
        <button className="btn btn-sm" onClick={() => download(history.raw)}>下载当前原始数据</button>
        {history.issues.length > 0 ? <ul className="small">{history.issues.map((issue, i) => <li key={i}>{issue.row ? `第 ${issue.row} 条：` : ''}{issue.message}</li>)}</ul> : <p className="small muted">未发现日期、重复记录或开高低收格式问题。</p>}
        <label>价格历史 JSON<textarea className="input" rows={12} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} /></label>
        <div className="row wrap gap-8"><button className="btn btn-sm" disabled={busy} onClick={() => saveHistory()}>保存并更新截至日期</button><button className="btn btn-sm" onClick={() => setHistory(null)}>关闭</button></div>
        {history.revisions.length > 0 && <div><strong>历史版本</strong><ul>{history.revisions.map((revision) => <li key={revision.id} className="row wrap gap-8">{new Date(revision.createdAt).toLocaleString()} · 截至 {revision.asOf ?? '未知'} <button className="btn btn-sm" disabled={busy} onClick={async () => { try { const r = await api(`/invest/user-data/${history.id}/history/${revision.id}`); download(r.raw); } catch (e) { ui.error(e); } }}>下载</button> <button className="btn btn-sm" disabled={busy} onClick={() => saveHistory(revision.id)}>恢复此版本</button></li>)}</ul></div>}
      </div>}
    </div>
  );
}
