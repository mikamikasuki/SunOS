'use client';
import { Lightbulb } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import type { Workflow } from '@/lib/types';

interface Suggestion { templateId: string; name: string; description: string; reason: string; scheduled: boolean; needsInput: boolean }

/**
 * 适合你的流程: built-in flows chosen from the person's own records (server: workflows/suggest.ts), each with the
 * record that makes it relevant. A scheduled flow without required inputs is switched on in one click; one that
 * needs inputs opens so they can be filled in.
 */
/** One line under a module's own card, shown only when the suggestion engine picked this flow for the person. */
export function SuggestFlow({ ids }: { ids: string[] }) {
  const { data } = useApi<{ items: Suggestion[] }>('/workflows/suggestions');
  const use = useEnable();
  const s = data?.items.find((x) => ids.includes(x.templateId));
  if (!s) return null;
  return (
    <div className="small row gap-8 wrap" style={{ marginTop: 10, padding: '8px 10px', border: '1px dashed var(--border)', borderRadius: 10 }}>
      <Lightbulb size={14} className="faint" /><span className="grow" style={{ minWidth: 200 }}><b>{s.name}</b>：{s.reason}</span>
      <button className="btn btn-sm" disabled={use.busy === s.templateId} onClick={() => use.run(s)}>{use.busy === s.templateId ? <Spinner /> : null}{s.scheduled && !s.needsInput ? '自动帮我做' : '设置'}</button>
    </div>
  );
}

function useEnable() {
  const ui = useUi();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (s: Suggestion) => {
    setBusy(s.templateId);
    try {
      const w = await api<Workflow>('/workflows', { body: { templateId: s.templateId } });
      if (s.scheduled && !s.needsInput) {
        await api(`/workflows/${w.id}`, { method: 'PUT', body: { name: w.name, description: w.description, icon: w.icon, graph: w.graph, trigger: w.trigger, inputs: w.inputs, enabled: true } });
        await invalidate('/workflows', '/workflows/suggestions', '/dashboard');
        ui.toast(`已启用「${s.name}」，会按计划自动运行，结果发到收件箱`, 'success');
      } else {
        await invalidate('/workflows', '/workflows/suggestions');
        router.push(`/workflows/${w.id}`);
      }
    } catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  return { busy, run };
}

export function FlowSuggestions() {
  const { data } = useApi<{ items: Suggestion[] }>('/workflows/suggestions');
  const { busy, run: use } = useEnable();
  if (!data?.items.length) return null;
  return (
    <section className="card card-pad" style={{ marginBottom: 16 }}>
      <h3 className="sec-h"><Lightbulb size={16} />适合你的流程</h3>
      <p className="tiny faint" style={{ marginBottom: 8 }}>根据你现在的记录挑出来的，每一条都写了依据。已经建过的不会再推荐。</p>
      <div className="col gap-10">{data.items.map((s) => (
        <div key={s.templateId} className="digest-item row between gap-12 wrap">
          <div className="grow" style={{ minWidth: 220 }}>
            <div className="small strong">{s.name}</div>
            <div className="small" style={{ marginTop: 2 }}>{s.reason}</div>
            <div className="tiny muted" style={{ marginTop: 2 }}>{s.description}</div>
          </div>
          <button className="btn btn-sm btn-primary" disabled={busy === s.templateId} onClick={() => use(s)}>{busy === s.templateId ? <Spinner /> : null}{s.scheduled && !s.needsInput ? '启用' : '设置并启用'}</button>
        </div>
      ))}</div>
    </section>
  );
}
