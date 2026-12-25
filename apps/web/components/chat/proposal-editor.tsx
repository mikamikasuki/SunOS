'use client';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { addDays, localDate } from '@/lib/format';
import type { Proposal } from '@/lib/types';

/** Record proposals the user can change before applying; the server checks the edit like the original. */
export const editableKinds = ['log_money', 'log_health', 'add_date', 'add_tasks'];

const healthFields: Record<string, { key: string; label: string; unit: string; step?: number }[]> = {
  meal: [{ key: 'kcal', label: '热量', unit: 'kcal' }, { key: 'proteinG', label: '蛋白质', unit: 'g' }],
  workout: [{ key: 'minutes', label: '时长', unit: '分钟' }, { key: 'intensity', label: '强度 1-5', unit: '' }],
  sleep: [{ key: 'hours', label: '时长', unit: '小时', step: 0.5 }, { key: 'quality', label: '质量 1-5', unit: '' }],
  weight: [{ key: 'kg', label: '体重', unit: 'kg', step: 0.1 }],
  water: [{ key: 'ml', label: '饮水', unit: 'ml' }],
};

const daysFromToday = (date: string) => Math.round((new Date(`${date}T00:00:00`).getTime() - new Date(`${localDate()}T00:00:00`).getTime()) / 86_400_000);

function Num({ label, unit, value, step, onChange }: { label: string; unit: string; value: unknown; step?: number; onChange: (v: number | undefined) => void }) {
  return (
    <label className="proposal-field">
      <span>{label}</span>
      <span className="row gap-6">
        <input className="input" type="number" inputMode="decimal" step={step ?? 1} value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
        {unit && <span className="tiny faint">{unit}</span>}
      </span>
    </label>
  );
}

function Text({ label, value, type = 'text', onChange }: { label: string; value: unknown; type?: 'text' | 'date' | 'time'; onChange: (v: string) => void }) {
  return (
    <label className="proposal-field">
      <span>{label}</span>
      <input className="input" type={type} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Turns a proposal's stored arguments into the shape the server's checks expect, and back. */
function initial(p: Proposal): Record<string, any> {
  const a = p.args ?? {};
  if (p.kind === 'add_date') return a.kind === 'anniversary' ? { kind: 'anniversary', title: a.title, date: a.since } : { kind: 'deadline', title: a.title, date: a.date, time: a.time, zone: a.timezoneUnresolved ? a.originalZone ?? '' : '', original: a.original, originalZone: a.originalZone, timezoneUnresolved: a.timezoneUnresolved };
  if (p.kind === 'add_tasks') return { items: (a.items ?? []).map((i: any) => ({ title: i.title, notes: i.notes, due: Number.isInteger(i.dueInDays) ? addDays(localDate(), i.dueInDays) : '' })) };
  return { ...a, data: a.data ? { ...a.data } : undefined };
}
function toArgs(kind: string, v: Record<string, any>) {
  if (kind === 'add_tasks') return { items: v.items.filter((i: any) => String(i.title ?? '').trim()).map((i: any) => ({ title: i.title.trim(), ...(i.notes ? { notes: i.notes } : {}), ...(i.due ? { dueInDays: daysFromToday(i.due) } : {}) })) };
  if (kind === 'log_money' || kind === 'log_health') return { ...v, date: v.date || undefined };
  return v;
}

export function ProposalEditor({ proposal, onSave, onCancel }: { proposal: Proposal; onSave: (args: Record<string, any>) => Promise<void>; onCancel: () => void }) {
  const [v, setV] = useState<Record<string, any>>(() => initial(proposal));
  const [saving, setSaving] = useState(false);
  const set = (patch: Record<string, any>) => setV((cur) => ({ ...cur, ...patch }));
  const save = async () => { setSaving(true); try { await onSave(toArgs(proposal.kind, v)); } finally { setSaving(false); } };
  let fields: React.ReactNode = null;
  if (proposal.kind === 'log_money') {
    fields = <>
      <label className="proposal-field"><span>类型</span>
        <select className="select" value={v.direction} onChange={(e) => set({ direction: e.target.value })}>
          <option value="spend">花钱</option><option value="save">攒钱</option><option value="invest">定投</option>
        </select>
      </label>
      <Num label="金额" unit="元" step={0.01} value={v.amount} onChange={(amount) => set({ amount })} />
      <Text label="分类" value={v.category} onChange={(category) => set({ category })} />
      <Text label="日期" type="date" value={v.date ?? localDate()} onChange={(date) => set({ date })} />
    </>;
  } else if (proposal.kind === 'log_health') {
    fields = <>
      {(healthFields[v.kind] ?? []).map((f) => <Num key={f.key} label={f.label} unit={f.unit} step={f.step} value={v.data?.[f.key]} onChange={(n) => set({ data: { ...v.data, [f.key]: n } })} />)}
      <Text label="说明" value={v.title} onChange={(title) => set({ title })} />
      <Text label="日期" type="date" value={v.date ?? localDate()} onChange={(date) => set({ date })} />
    </>;
  } else if (proposal.kind === 'add_date') {
    fields = <>
      <Text label="名称" value={v.title} onChange={(title) => set({ title })} />
      <Text label={v.kind === 'anniversary' ? '开始的那一天' : v.timezoneUnresolved ? '截止日期（来源原值）' : '截止日期（北京时间）'} type="date" value={v.date} onChange={(date) => set({ date, original: undefined })} />
      {v.kind === 'deadline' && <Text label="时间" type="time" value={v.time} onChange={(time) => set({ time, original: undefined })} />}
      {v.kind === 'deadline' && v.timezoneUnresolved && <p className="tiny faint">时区 {v.zone} 未换算；日期和时间仍是来源原值。</p>}
    </>;
  } else if (proposal.kind === 'add_tasks') {
    const items: any[] = v.items;
    const setItem = (i: number, patch: Record<string, any>) => set({ items: items.map((x, n) => (n === i ? { ...x, ...patch } : x)) });
    fields = <>
      {items.map((item, i) => (
        <div key={i} className="proposal-task">
          <input className="input grow" aria-label={`待办 ${i + 1}`} value={item.title ?? ''} onChange={(e) => setItem(i, { title: e.target.value })} />
          <input className="input" type="date" aria-label={`待办 ${i + 1} 截止日期`} value={item.due ?? ''} onChange={(e) => setItem(i, { due: e.target.value })} />
          <button className="btn btn-ghost btn-icon btn-sm" aria-label={`删掉待办 ${i + 1}`} onClick={() => set({ items: items.filter((_, n) => n !== i) })} disabled={items.length <= 1}><X size={14} /></button>
        </div>
      ))}
      {items.length < 20 && <button className="btn btn-ghost btn-sm" onClick={() => set({ items: [...items, { title: '', due: '' }] })}><Plus size={14} />再加一条</button>}
    </>;
  }
  return (
    <div className="proposal-editor">
      {fields}
      <div className="row end gap-6">
        <button className="btn btn-ghost btn-sm" onClick={onCancel} disabled={saving}>取消</button>
        <button className="btn btn-sm" onClick={save} disabled={saving}>{saving ? <Spinner /> : null}保存修改</button>
      </div>
    </div>
  );
}
