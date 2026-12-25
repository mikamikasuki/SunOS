'use client';
import { workspaceFetch } from '@/lib/desktop-fetch';
import { Cpu, Globe2, HardDrive } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApi } from '@/lib/api';
import type { Effort, ModelRef, ModelSettings, Provider } from '@/lib/types';

const effortLabels: Record<Effort, string> = { low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大', ultra: '极限' };
const effortKinds = new Set(['anthropic', 'claude_cli', 'codex_cli', 'openai_compatible', 'ollama']);

export function useProviders() {
  return useApi<{ items: Provider[] }>('/providers');
}

export function modelLabel(ref: ModelRef | null | undefined, providers: Provider[] | undefined) {
  if (!ref) return '默认模型';
  const provider = providers?.find((p) => p.id === ref.providerId);
  const model = provider?.models.find((m) => m.id === ref.model);
  const label = provider ? (model?.label ?? ref.model) : `${ref.model}（服务 ${ref.providerId} 不存在）`;
  return `${label}${ref.effort ? ` · ${effortLabels[ref.effort]}` : ''}`;
}

export function LocationBadge({ location }: { location: 'local' | 'remote' }) {
  return location === 'local'
    ? <span className="badge badge-green"><HardDrive />本地</span>
    : <span className="badge badge-blue"><Globe2 />远程</span>;
}

/** Provider → model → effort selector. `null` means "use the configured default". */
export function ModelSelect({ value, onChange, allowDefault = true, defaultLabel = '使用默认模型', labelContext }: { value: ModelRef | null | undefined; onChange: (v: ModelRef | null) => void; allowDefault?: boolean; defaultLabel?: string; labelContext?: string }) {
  const { data } = useProviders();
  const allProviders = data?.items ?? [];
  const providers = allProviders.filter((p) => p.enabled);
  const selectedProvider = allProviders.find((p) => p.id === value?.providerId);
  const provider = selectedProvider?.enabled ? selectedProvider : undefined;
  const [discovered, setDiscovered] = useState<Record<string, { id: string; label?: string }[]>>({});

  useEffect(() => {
    if (!provider || discovered[provider.id] || provider.kind === 'claude_cli' || provider.kind === 'codex_cli' || provider.kind === 'anthropic') return;
    workspaceFetch(`/api/providers/${provider.id}/models`).then((r) => r.json()).then((d) => setDiscovered((s) => ({ ...s, [provider.id]: d.items ?? [] }))).catch(() => {});
  }, [provider, discovered]);

  const models = provider ? (discovered[provider.id]?.length ? discovered[provider.id] : provider.models) : [];
  const staleModel = Boolean(provider && value?.model && models.length > 0 && !models.some((m) => m.id === value.model));
  const controlLabel = (name: string) => labelContext ? `${labelContext} ${name}` : name;

  return (
    <div className="col gap-6">
      <select aria-label={controlLabel('模型服务')} className="select" value={value?.providerId ?? ''} onChange={(e) => {
        const next = providers.find((p) => p.id === e.target.value);
        if (!next) return onChange(null);
        onChange({ providerId: next.id, model: next.models[0]?.id ?? '', effort: next.kind === 'codex_cli' || next.kind === 'claude_cli' || next.kind === 'anthropic' ? 'low' : null });
      }}>
        {allowDefault && <option value="">{defaultLabel}</option>}
        {!allowDefault && !value && <option value="">选择模型服务…</option>}
        {value?.providerId && (!selectedProvider || !selectedProvider.enabled) && <option value={value.providerId}>{selectedProvider ? `${selectedProvider.name}（已停用）` : `服务 ${value.providerId}（不存在）`}</option>}
        {providers.map((p) => <option key={p.id} value={p.id}>{p.name}（{p.location === 'local' ? '本地' : '远程'}）</option>)}
      </select>
      {value?.providerId && !provider && <div role="alert" className="tiny" style={{ color: 'var(--red)' }}>{selectedProvider ? `模型服务「${selectedProvider.name}」已停用。请启用该服务或重新选择服务。` : `模型服务「${value.providerId}」已不存在。请添加服务后选择，或改选其他服务。`}</div>}
      {provider && (
        <div className="row gap-6">
          {models.length ? (
            <select aria-label={controlLabel('模型名称')} className="select grow" value={value?.model ?? ''} onChange={(e) => onChange({ ...value!, model: e.target.value })}>
              {!models.some((m) => m.id === value?.model) && <option value={value?.model ?? ''}>{value?.model || '选择模型'}</option>}
              {models.map((m) => <option key={m.id} value={m.id}>{m.label ?? m.id}</option>)}
            </select>
          ) : (
            <input aria-label={controlLabel('模型名称')} className="input grow" placeholder="模型名称，如 qwen3:8b" value={value?.model ?? ''} onChange={(e) => onChange({ ...value!, model: e.target.value })} />
          )}
          {effortKinds.has(provider.kind) && (
            <select aria-label={controlLabel('推理强度')} className="select" style={{ width: 132 }} value={value?.effort ?? ''} onChange={(e) => onChange({ ...value!, effort: (e.target.value || null) as Effort | null })} title="推理强度">
              <option value="">强度：默认</option>
              {(Object.keys(effortLabels) as Effort[]).filter((k) => k !== 'ultra' || provider.kind === 'codex_cli').map((k) => <option key={k} value={k}>强度：{effortLabels[k]}</option>)}
            </select>
          )}
        </div>
      )}
      {staleModel && <div role="alert" className="tiny" style={{ color: 'var(--red)' }}>模型「{value?.model}」不在该服务当前模型列表中；请重新选择或在服务设置中恢复该模型。</div>}
    </div>
  );
}

/** Compact chip that opens a model selector popover. */
export function ModelChip({ value, onChange, feature }: { value: ModelRef | null; onChange: (v: ModelRef | null) => void; feature?: string }) {
  const { data } = useProviders();
  const { data: settings } = useApi<ModelSettings>('/settings/models');
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const effective = value ?? (feature ? settings?.features[feature] : null) ?? settings?.default ?? null;
  const provider = data?.items.find((p) => p.id === effective?.providerId);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const rect = button.current?.getBoundingClientRect();
  return (
    <>
      <button ref={button} type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(!open)} title="选择这次使用的模型">
        <Cpu />{effective ? modelLabel(effective, data?.items) : '未选择模型'}
        {provider && <span className={`dot`} style={{ color: provider.location === 'local' ? 'var(--green)' : 'var(--blue)' }} />}
      </button>
      {open && rect && createPortal(
        <div ref={panel} className="menu" style={{ top: Math.min(rect.bottom + 4, window.innerHeight - 200), left: Math.max(8, Math.min(rect.left, window.innerWidth - 340)), width: 320, padding: 12 }}>
          <div className="label" style={{ marginBottom: 8 }}>本次使用的模型</div>
          <ModelSelect value={value} onChange={onChange} />
          {provider && <div className="row small faint" style={{ marginTop: 10 }}><LocationBadge location={provider.location} />{provider.kind === 'claude_cli' || provider.kind === 'codex_cli' ? '位置标签由用户配置，未验证；通过本机 CLI 调用，数据去向由 CLI 的服务配置决定' : '位置标签由用户配置，未验证；HTTP 请求发送至 Base URL，本地标签不保证数据仅在本机处理'}</div>}
        </div>,
        document.body,
      )}
    </>
  );
}
