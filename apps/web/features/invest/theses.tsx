'use client';
import { CheckCircle2, CircleHelp, Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Empty, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, useApi } from '@/lib/api';
import type { InvestFact, Thesis } from '@/lib/types';
import { timeAgo } from '@/lib/format';

type Cond = Thesis['conditions'][number];
const stateIcon = { ok: <CheckCircle2 size={13} className="check-ok" />, triggered: <ShieldAlert size={13} className="down" />, unknown: <CircleHelp size={13} className="faint" />, manual: <CircleHelp size={13} className="faint" /> };

export function ThesisTracker({ mapId, symbol, facts }: { mapId: string; symbol: string; facts: InvestFact[] }) {
  const ui = useUi();
  const { data, mutate } = useApi<{ items: Thesis[] }>(`/invest/theses?mapId=${mapId}`);
  const { data: sched, mutate: mutateSched } = useApi<{ workflowId: string | null; enabled: boolean; nextRunAt: string | null }>('/invest/theses/schedule');
  const toggleSchedule = async (v: boolean) => { try { await api('/invest/theses/schedule', { method: 'PUT', body: { enabled: v } }); await mutateSched(); ui.toast(v ? '已开启：每个交易日收盘后自动检查所有论点' : '已关闭自动检查'); } catch (e) { ui.error(e); } };
  const [editing, setEditing] = useState<Partial<Thesis> | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const autoChecked = useRef(false);

  const check = async (id: string) => {
    setChecking(id);
    try { await api(`/invest/theses/${id}/check`, { method: 'POST' }); await mutate(); } catch (e) { ui.error(e); } finally { setChecking(null); }
  };
  // Check active theses once per visit when the last check is older than a day.
  useEffect(() => {
    if (!data || autoChecked.current) return;
    autoChecked.current = true;
    for (const t of data.items) if (t.status !== 'closed' && t.conditions.some((c) => c.factLabel) && (!t.lastCheckedAt || Date.now() - Date.parse(t.lastCheckedAt) > 86_400_000)) void check(t.id);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!editing?.title?.trim()) return ui.toast('写一句论点标题');
    const body = { mapId, symbol, title: editing.title, thesis: editing.thesis ?? '', evidence: (editing.evidence ?? []).filter(Boolean), conditions: (editing.conditions ?? []).filter((c) => c.text.trim()) };
    try {
      if (editing.id) await api(`/invest/theses/${editing.id}`, { method: 'PATCH', body }); else await api('/invest/theses', { body });
      setEditing(null); await mutate();
    } catch (e) { ui.error(e); }
  };
  const remove = async (t: Thesis) => { if (await ui.confirm({ title: `删除论点「${t.title}」？`, danger: true, confirmLabel: '删除' })) { await api(`/invest/theses/${t.id}`, { method: 'DELETE' }); await mutate(); } };
  const setCond = (i: number, patch: Partial<Cond>) => setEditing({ ...editing, conditions: (editing!.conditions ?? []).map((c, k) => (k === i ? { ...c, ...patch } : c)) });
  const numericFacts = facts.filter((f) => !/^回测|^信号统计|^敏感性|^情景|^交叉核对/.test(f.label));

  return (
    <div className="isection">
      <div className="row between"><p className="small muted" style={{ margin: 0 }}>写下你的论点、支持它的证据，以及会证明它错误的具体条件。能用指标表达的条件，每次打开这张地图都会用最新数据自动检查，触发时发到收件箱。</p>
        <button className="btn btn-sm" onClick={() => setEditing({ title: '', thesis: '', evidence: [''], conditions: [{ id: 'c1', text: '' }] })}><Plus />新论点</button></div>
      {sched && <div className="row gap-10 small"><Switch checked={sched.enabled} onChange={toggleSchedule} label="每个交易日收盘后自动检查所有论点，触发时发到收件箱" />{sched.enabled && sched.nextRunAt && <span className="tiny faint">下次 {new Date(sched.nextRunAt).toLocaleString('zh-CN')}</span>}</div>}

      {editing && (
        <div className="icard">
          <input className="input" placeholder="论点一句话，例如：利润率扩张能持续两年" value={editing.title ?? ''} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
          <textarea className="input" rows={3} placeholder="展开说明：为什么成立、依赖什么" value={editing.thesis ?? ''} onChange={(e) => setEditing({ ...editing, thesis: e.target.value })} />
          <div className="small strong">证据</div>
          {(editing.evidence ?? []).map((ev, i) => <input key={i} className="input input-sm" placeholder="一条证据" value={ev} onChange={(e) => setEditing({ ...editing, evidence: (editing.evidence ?? []).map((x, k) => (k === i ? e.target.value : x)) })} />)}
          <button className="btn btn-xs" onClick={() => setEditing({ ...editing, evidence: [...(editing.evidence ?? []), ''] })}><Plus size={12} />添加证据</button>
          <div className="small strong">证伪条件</div>
          {(editing.conditions ?? []).map((c, i) => (
            <div key={i} className="cond-row">
              <input className="input input-sm" placeholder="条件描述，例如：经营利润率跌破 25%" value={c.text} onChange={(e) => setCond(i, { text: e.target.value })} />
              <select className="input input-sm" value={c.factLabel ?? ''} onChange={(e) => setCond(i, { factLabel: e.target.value || undefined })} aria-label="自动检查的指标">
                <option value="">只人工判断</option>{numericFacts.map((f) => <option key={f.id} value={f.label}>{f.label}（现 {f.display}）</option>)}
              </select>
              <select className="input input-sm" value={c.op ?? '<'} disabled={!c.factLabel} onChange={(e) => setCond(i, { op: e.target.value as Cond['op'] })} aria-label="比较">{['<', '<=', '>', '>='].map((o) => <option key={o}>{o}</option>)}</select>
              <input className="input input-sm" type="number" placeholder="阈值" disabled={!c.factLabel} value={c.value ?? ''} onChange={(e) => setCond(i, { value: e.target.value === '' ? undefined : Number(e.target.value), op: c.op ?? '<' })} aria-label="阈值（百分比填数字，如 25 表示 25%）" />
              <button className="btn btn-ghost btn-icon btn-xs" onClick={() => setEditing({ ...editing, conditions: (editing.conditions ?? []).filter((_, k) => k !== i) })} aria-label="删除条件"><Trash2 size={13} /></button>
            </div>
          ))}
          <button className="btn btn-xs" onClick={() => setEditing({ ...editing, conditions: [...(editing.conditions ?? []), { id: `c${Date.now()}`, text: '' }] })}><Plus size={12} />添加条件</button>
          <p className="tiny faint" style={{ margin: 0 }}>百分比指标的阈值直接填数字，例如 25 表示 25%。</p>
          <div className="row gap-8"><button className="btn btn-primary btn-sm" onClick={save}>保存</button><button className="btn btn-sm btn-ghost" onClick={() => setEditing(null)}>取消</button></div>
        </div>
      )}

      {data && !data.items.length && !editing && <Empty compact title="还没有论点" icon={<ShieldCheck />}>运行深度分析后会根据「什么会推翻结论」自动建立一条论点；也可以自己写。</Empty>}
      {data?.items.map((t) => {
        const last = t.checks[0];
        return (
          <div key={t.id} className="icard">
            <div className="row between wrap gap-8">
              <div className="row gap-8"><span className={`badge ${t.status === 'broken' ? 'tone-red' : t.status === 'closed' ? '' : 'tone-green'}`}>{t.status === 'broken' ? '条件已触发' : t.status === 'closed' ? '已结束' : '进行中'}</span><b>{t.title}</b></div>
              <div className="row gap-6">
                <button className="btn btn-xs" disabled={checking === t.id} onClick={() => check(t.id)}>{checking === t.id ? <Spinner /> : <ShieldCheck size={12} />}立即检查</button>
                <button className="btn btn-xs btn-ghost" onClick={() => setEditing(t)}>编辑</button>
                <select className="input input-sm" style={{ width: 96 }} value={t.status} onChange={async (e) => { await api(`/invest/theses/${t.id}`, { method: 'PATCH', body: { status: e.target.value } }); await mutate(); }} aria-label="状态"><option value="active">进行中</option><option value="broken">已触发</option><option value="closed">已结束</option></select>
                <button className="btn btn-ghost btn-icon btn-xs" onClick={() => remove(t)} aria-label="删除"><Trash2 size={13} /></button>
              </div>
            </div>
            {t.thesis && <p className="small" style={{ margin: 0 }}>{t.thesis}</p>}
            {t.evidence.length > 0 && <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{t.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>}
            <div className="small strong">证伪条件{last ? <span className="tiny faint">（{timeAgo(last.at)}检查，数据截至 {last.asOf}）</span> : null}</div>
            <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }} className="small">
              {t.conditions.map((c) => { const r = last?.results.find((x) => x.id === c.id); return <li key={c.id} className="row gap-6" style={{ alignItems: 'flex-start' }}>{r ? stateIcon[r.state] : stateIcon.manual}<span>{c.text}{r && r.state !== 'manual' ? <span className="faint"> — {r.detail}</span> : c.factLabel ? <span className="faint"> — 尚未检查</span> : <span className="faint"> — 人工判断</span>}</span></li>; })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
