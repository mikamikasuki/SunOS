'use client';
import { Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { Field, Spinner } from '@/components/ui/misc';
import { useApi } from '@/lib/api';
import type { MapSummary, WfInput } from '@/lib/types';

export function InputControl({ input, value, onChange }: { input: WfInput; value: string; onChange: (v: string) => void }) {
  const { data: maps } = useApi<{ items: MapSummary[] }>(input.type === 'map' ? '/maps' : null);
  if (input.type === 'textarea') return <textarea className="textarea" rows={4} value={value} onChange={(e) => onChange(e.target.value)} />;
  if (input.type === 'map') {
    return (
      <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">选择地图…</option>
        {maps?.items.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
      </select>
    );
  }
  return <input className="input" type={input.type === 'number' ? 'number' : input.type === 'url' ? 'url' : 'text'} value={value} onChange={(e) => onChange(e.target.value)} placeholder={input.type === 'url' ? 'https://' : ''} />;
}

export function RunDialog({ open, inputs, onClose, onRun }: { open: boolean; inputs: WfInput[]; onClose: () => void; onRun: (input: Record<string, string>) => Promise<boolean> }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const currentInputs = useRef(inputs);
  currentInputs.current = inputs;
  useEffect(() => { if (open) setValues(Object.fromEntries(currentInputs.current.map((i) => [i.key, i.default ?? '']))); }, [open]);
  const missing = inputs.some((i) => i.required && !values[i.key]?.toString().trim());
  return (
    <Dialog open={open} onClose={onClose} title="运行工作流" description="填写本次运行的输入。"
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={missing || busy} onClick={async () => { setBusy(true); try { if (await onRun(values)) onClose(); } finally { setBusy(false); } }}>{busy ? <Spinner /> : <Play />}运行</button></>}>
      {inputs.map((i) => (
        <Field key={i.key} label={<>{i.label}{i.required && <span style={{ color: 'var(--red)' }}> *</span>}</>}>
          <InputControl input={i} value={values[i.key] ?? ''} onChange={(v) => setValues({ ...values, [i.key]: v })} />
        </Field>
      ))}
    </Dialog>
  );
}
