'use client';
import { AlertTriangle, Database, Info, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import type { InvestFact, InvestFacts, InvestNotice, InvestSettings, InvestSource } from '@/lib/types';

export const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`);
export const usd = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`);
export const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toLocaleString('zh-CN', { maximumFractionDigits: d }));
export const tone = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) || v === 0 ? '' : v > 0 ? 'up' : 'down');

export function useInvestSettings() {
  return useApi<{ settings: InvestSettings; notice: InvestNotice }>('/invest/settings');
}

/** The scope note, shown once on entering the section; dismissing stores it in the local settings. */
export function ScopeNotice({ force }: { force?: boolean }) {
  const { data, mutate } = useInvestSettings();
  if (!data || (data.settings.noticeSeen && !force)) return null;
  const n = data.notice;
  const dismiss = async () => { await api('/invest/settings', { method: 'PUT', body: { noticeSeen: true } }); await mutate(); };
  return (
    <div className="notice" role="note">
      <Info size={16} />
      <div className="grow"><b>{n.title}</b><p style={{ margin: '4px 0 0' }}>{n.body}</p><p style={{ margin: '6px 0 0' }}>{n.privacy}</p></div>
      {!force && <button className="btn btn-ghost btn-icon btn-sm" onClick={dismiss} aria-label="知道了"><X /></button>}
    </div>
  );
}

/** Stats for a set of facts. Every value carries its source and as-of date in the tooltip and accessible label. */
export function StatGrid({ facts, labels, match, limit }: { facts: InvestFact[]; labels?: string[]; match?: (f: InvestFact) => boolean; limit?: number }) {
  const list = labels ? labels.map((l) => facts.find((f) => f.label === l)).filter((f): f is InvestFact => !!f) : facts.filter(match ?? (() => true));
  if (!list.length) return null;
  return (
    <div className="stat-grid">
      {list.slice(0, limit ?? list.length).map((f) => (
        <div key={f.id} className={`stat${f.stale ? ' stale' : ''}`} title={`${f.label}\n${f.display}\n来源：${f.source}\n日期：${f.asOf}`} aria-label={`${f.label} ${f.display}，来源 ${f.source}，日期 ${f.asOf}`}>
          <span className="k">{f.label}</span>
          <span className={`v ${['pct', 'pp'].includes(f.unit) && /收益|超额|涨跌|变化|盈亏|贡献/.test(f.label) ? tone(f.value) : ''}`}>{f.display}</span>
        </div>
      ))}
    </div>
  );
}

export function SourceChips({ sources }: { sources: InvestSource[] }) {
  const uniq = [...new Map(sources.map((s) => [s.label, s])).values()];
  return <div className="row wrap gap-6">{uniq.map((s) => <span key={s.label} className={`src-chip${s.stale ? ' stale' : ''}`} title={(s.notes ?? []).join('\n')}><Database size={11} />{s.label} · {s.asOf.slice(0, 10)}{s.stale ? ' · 可能过期' : ''}</span>)}</div>;
}

export function MissingList({ facts, section }: { facts: InvestFacts; section?: string }) {
  const items = facts.missing.filter((m) => !section || m.section === section);
  if (!items.length) return null;
  return (
    <div className="icard" style={{ background: 'var(--bg-subtle)' }}>
      <h3 className="row gap-6"><AlertTriangle size={14} />缺失或受限的数据</h3>
      <ul className="missing-list" style={{ margin: 0, padding: 0 }}>{items.map((m, i) => <li key={i}><span><b style={{ fontWeight: 500 }}>{m.label}</b>：{m.reason}</span></li>)}</ul>
    </div>
  );
}

/** Every fact of the run, searchable, with source and as-of — the audit trail behind every chart and sentence. */
export function FactsTable({ facts }: { facts: InvestFacts }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => facts.facts.filter((f) => !q || f.label.includes(q) || f.id === q.toUpperCase() || f.source.includes(q)), [facts, q]);
  return (
    <div className="icard">
      <div className="row between wrap gap-8">
        <h3>数据与来源（{facts.facts.length} 项）</h3>
        <div className="input-group" style={{ width: 220 }}><Search /><input className="input input-sm" placeholder="搜索指标、编号或来源" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      <div className="table-scroll" style={{ maxHeight: 420, overflowY: 'auto' }}>
        <table className="itable">
          <thead><tr><th>编号</th><th>板块</th><th>指标</th><th className="r">数值</th><th>来源</th><th>日期</th></tr></thead>
          <tbody>{list.map((f) => <tr key={f.id}><td className="faint">{f.id}</td><td>{f.section}</td><td>{f.label}</td><td className="r">{f.display}</td><td className="faint">{f.source}</td><td className={f.stale ? 'check-bad' : 'faint'}>{f.asOf.slice(0, 10)}{f.stale ? ' 过期' : ''}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

export const factOf = (facts: InvestFacts, label: string) => facts.facts.find((f) => f.label === label) ?? null;

export function useSaveSettings() {
  const ui = useUi();
  return async (body: Partial<InvestSettings> & { keys?: Record<string, string | null> }) => {
    try { await api('/invest/settings', { method: 'PUT', body }); await invalidate('/invest/settings'); ui.toast('已保存'); } catch (e) { ui.error(e); }
  };
}
