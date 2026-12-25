'use client';
import { AlertTriangle, ChevronDown, FlaskConical, Globe2, Map as MapIcon, Plus, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ModelSelect, useProviders } from '@/components/model-picker';
import { Menu } from '@/components/ui/menu';
import { Field, Markdown, Segmented, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { describeCron } from '@/lib/format';
import type { FieldSpec, MapDetail, MapSummary, NodeTypeSpec, OutputField, WfGraph, WfInput, WfNode, WfTrigger, Workflow } from '@/lib/types';
import { dataGroups, tokenLabel } from './data-sources';
import { categoryLabel, categoryTone, WfIcon } from './icons';
import { StatusBadge } from './runs';
import { TemplateInput } from './template-input';

type Wf = { graph: WfGraph; role: Workflow['role']; inputs: WfInput[]; mapId: string | null };

function visible(field: FieldSpec, config: Record<string, any>) {
  if (!field.showIf) return true;
  const current = config[field.showIf.key] ?? field.default;
  return Array.isArray(field.showIf.equals) ? field.showIf.equals.includes(current) : current === field.showIf.equals;
}

const multilineKeys = new Set(['prompt', 'body', 'question', 'content', 'template', 'system']);

function isInputKeyConsumed(graph: WfGraph, key: string) {
  const serialized = JSON.stringify(graph);
  return serialized.includes(`input.${key}`)
    || serialized.includes(`input['${key}']`)
    || serialized.includes(`input["${key}"]`);
}

function KeyValue({ value, onChange }: { value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const entries = Object.entries(value ?? {});
  return (
    <div className="col gap-6">
      {entries.map(([k, v], i) => (
        <div key={i} className="row gap-6">
          <input className="input input-sm" placeholder="名称" value={k} onChange={(e) => { const next = [...entries]; next[i] = [e.target.value, v]; onChange(Object.fromEntries(next)); }} />
          <input className="input input-sm" placeholder="值" value={v} onChange={(e) => { const next = [...entries]; next[i] = [k, e.target.value]; onChange(Object.fromEntries(next)); }} />
          <button className="btn btn-ghost btn-icon btn-sm" onClick={() => onChange(Object.fromEntries(entries.filter((_, j) => j !== i)))}><X /></button>
        </div>
      ))}
      <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => onChange({ ...value, '': '' })}><Plus />添加</button>
    </div>
  );
}

const fieldTypes: { value: OutputField['type']; label: string }[] = [
  { value: 'text', label: '一段文字' }, { value: 'list', label: '列表' }, { value: 'objects', label: '条目列表（每条有标题和说明）' }, { value: 'number', label: '数字' }, { value: 'boolean', label: '是 / 否' },
];

const slug = (label: string) => label.replace(/[\s.|{}[\]"'`]/g, '');

/** Structured-output builder: people name the pieces they want instead of writing JSON Schema. */
function FieldsBuilder({ value, onChange }: { value: OutputField[] | undefined; onChange: (v: OutputField[]) => void }) {
  const fields = value ?? [];
  const set = (i: number, patch: Partial<OutputField>) => onChange(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  return (
    <div className="col gap-6">
      {fields.map((f, i) => (
        <div key={i} className="field-row">
          <div className="row gap-6">
            <input className="input input-sm grow" placeholder="字段名，如「要点」" value={f.label ?? f.name}
              onChange={(e) => {
                // Names follow the label unless the field came with its own name (templates reference those).
                const follows = !f.name || /^field\d+$/.test(f.name) || f.name === slug(f.label ?? '');
                set(i, { label: e.target.value, name: follows ? slug(e.target.value) || `field${i + 1}` : f.name });
              }} />
            <select className="select input-sm" style={{ width: 150 }} value={f.type} onChange={(e) => set(i, { type: e.target.value as OutputField['type'] })}>{fieldTypes.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
            <button className="btn btn-ghost btn-icon btn-sm" onClick={() => onChange(fields.filter((_, j) => j !== i))} aria-label="删除"><X /></button>
          </div>
          <input className="input input-sm" placeholder="写给 AI 的说明（可选），如「3 到 5 条，每条一句话」" value={f.description ?? ''} onChange={(e) => set(i, { description: e.target.value })} />
          {f.type === 'objects' && (
            <input className="input input-sm mono" placeholder="每条包含：title, summary" value={(f.itemFields ?? [{ name: 'title', type: 'text' }, { name: 'summary', type: 'text' }]).map((x) => x.name).join(', ')}
              onChange={(e) => set(i, { itemFields: e.target.value.split(/[,，\s]+/).filter(Boolean).map((name) => ({ name, type: 'text' as const })) })} />
          )}
        </div>
      ))}
      <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => onChange([...fields, { name: `field${fields.length + 1}`, label: '', type: 'text' }])}><Plus />添加字段</button>
    </div>
  );
}

function NodePicker({ mapId, value, onChange, scout }: { mapId: string | null; value: string; onChange: (v: string) => void; scout: boolean }) {
  const { data } = useApi<MapDetail>(mapId && !/^\{\{/.test(mapId) ? `/maps/${mapId}` : null);
  const rows = useMemo(() => {
    if (!data) return [];
    const byParent = new Map<string | null, MapDetail['nodes']>();
    for (const n of data.nodes) byParent.set(n.parentId, [...(byParent.get(n.parentId) ?? []), n]);
    const out: { id: string; label: string }[] = [];
    const walk = (p: string | null, d: number) => { for (const n of (byParent.get(p) ?? []).sort((a, b) => a.position - b.position)) { if (out.length > 400) return; out.push({ id: n.id, label: `${'　'.repeat(d)}${n.title}` }); if (d < 3) walk(n.id, d + 1); } };
    walk(null, 0);
    return out;
  }, [data]);
  if (!mapId) return <p className="tiny faint">先选择地图</p>;
  return (
    <select className="select" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">{scout ? '斥候关注的节点（默认）' : '不指定'}</option>
      {scout && <option value="{{trigger.focus.id}}">斥候关注的节点</option>}
      {rows.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
    </select>
  );
}

function JsonConfig({ value, onChange }: { value: unknown; onChange: (value: unknown) => void }) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? {}, null, 2);
  const [draft, setDraft] = useState(text);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setDraft(text); }, [text]);
  return <><textarea className="textarea mono" rows={6} value={draft} aria-invalid={Boolean(error)} onChange={(e) => { setDraft(e.target.value); setError(null); }} onBlur={() => {
    try {
      const parsed: unknown = JSON.parse(draft);
      if (parsed === null || (typeof parsed !== 'object' && typeof parsed !== 'boolean') || Array.isArray(parsed)) throw new Error('请填写 JSON Schema 对象或布尔值');
      setError(null); onChange(parsed);
    } catch (e) { setError((e as Error).message); }
  }} />{error && <p role="alert" className="small" style={{ color: 'var(--red)' }}>格式定义无效：{error}。草稿保留，修正后才能运行。</p>}</>;
}

function ConfigField({ field, value, onChange, wf, nodeId, catalog, config }: { field: FieldSpec; value: any; onChange: (v: unknown) => void; wf: Wf; nodeId: string; catalog: NodeTypeSpec[]; config: Record<string, any> }) {
  const { data: maps } = useApi<{ items: MapSummary[] }>(field.type === 'map' ? '/maps' : null);
  const groups = useMemo(() => dataGroups({ graph: wf.graph, role: wf.role, inputs: wf.inputs }, nodeId, catalog), [wf.graph, wf.role, wf.inputs, nodeId, catalog]);
  const current = value ?? field.default ?? '';
  switch (field.type) {
    case 'model': return <ModelSelect value={value ?? null} onChange={onChange} />;
    case 'select': return <select className="select" value={current} onChange={(e) => onChange(e.target.value)}>{field.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
    case 'number': return <input className="input" style={{ maxWidth: 160 }} type="number" value={current} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />;
    case 'boolean': return <Switch checked={Boolean(current)} onChange={onChange} label={field.label} />;
    case 'fields': return <FieldsBuilder value={value} onChange={onChange} />;
    case 'json': return <JsonConfig value={current} onChange={onChange} />;
    case 'keyvalue': return <KeyValue value={current || {}} onChange={onChange} />;
    case 'code': return <textarea className="textarea mono" rows={10} spellCheck={false} value={current} onChange={(e) => onChange(e.target.value)} />;
    case 'node': return <NodePicker mapId={(config.mapId as string) || wf.mapId} value={current} onChange={onChange} scout={wf.role === 'scout'} />;
    case 'map': return (
      <select className="select" value={/^\{\{/.test(current) ? '__input' : current} onChange={(e) => onChange(e.target.value === '__input' ? '{{input.map}}' : e.target.value)}>
        <option value="">{wf.role === 'scout' ? '斥候所在的地图' : '不指定'}</option>
        {maps?.items.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
        {wf.inputs.some((i) => i.type === 'map') && <option value="__input">运行时选择的地图</option>}
      </select>
    );
    case 'template':
      return <TemplateInput value={current} onChange={onChange} groups={groups} labelOf={(t) => tokenLabel(t, wf, catalog)} multiline={multilineKeys.has(field.key)} placeholder={field.placeholder} />;
    case 'textarea': return <textarea className="textarea" rows={3} value={current} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />;
    default: return <input className="input" value={current} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />;
  }
}

/** Shows a step's result the way a person reads it: text as text, lists as lists. */
export function OutputPreview({ output, spec }: { output: any; spec?: NodeTypeSpec }) {
  const [raw, setRaw] = useState(false);
  if (output === null || output === undefined) return <p className="tiny faint">没有结果</p>;
  const main = spec?.outputs[0]?.key;
  const text = typeof output.report === 'string' ? output.report : typeof output.text === 'string' ? output.text : null;
  return (
    <div className="out-preview">
      <div className="row end"><button className="btn btn-ghost btn-sm" onClick={() => setRaw(!raw)}>{raw ? '易读视图' : '原始数据'}</button></div>
      {raw ? <pre className="json">{JSON.stringify(output, null, 2).slice(0, 20000)}</pre> : (
        <div className="col gap-12">
          {text && <div className="out-text"><Markdown>{text.length > 12000 ? `${text.slice(0, 12000)}…` : text}</Markdown></div>}
          {output.data && typeof output.data === 'object' && Object.entries(output.data).map(([k, v]) => (
            <div key={k}><div className="label">{k}</div>{Array.isArray(v) ? <ul className="out-list">{v.slice(0, 30).map((x, i) => <li key={i}>{typeof x === 'object' ? (x as any).title ? <><b>{(x as any).title}</b>{(x as any).summary ? `：${(x as any).summary}` : ''}</> : JSON.stringify(x) : String(x)}</li>)}</ul> : <div className="small">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</div>}</div>
          ))}
          {Array.isArray(output.items) && <><div className="label">共 {output.items.length} 条</div>{!text && <ul className="out-list">{output.items.slice(0, 20).map((x: any, i: number) => <li key={i}>{x.title ?? JSON.stringify(x)}</li>)}</ul>}</>}
          {Array.isArray(output.sources) && output.sources.length > 0 && <div><div className="label">参考来源</div><ol className="out-list">{output.sources.map((s: any, i: number) => <li key={i}><a href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a></li>)}</ol></div>}
          {typeof output.count === 'number' && !text && main === 'count' && <div className="small">数量：{output.count}</div>}
          {!text && !output.data && !output.items && !output.sources && typeof output.count !== 'number' && <pre className="json">{JSON.stringify(output, null, 2).slice(0, 4000)}</pre>}
        </div>
      )}
    </div>
  );
}

export function NodeInspector({ node, spec, wf, catalog, onChange, onDelete, onTest, issues, onClose }: {
  node: WfNode; spec: NodeTypeSpec; wf: Wf; catalog: NodeTypeSpec[]; onChange: (n: WfNode) => void; onClose?: () => void;
  onDelete: () => void; onTest: () => Promise<{ ok: boolean; output?: any; error?: string; durationMs: number }>; issues: string[];
}) {
  const [testResult, setTestResult] = useState<{ ok: boolean; output?: any; error?: string; durationMs: number } | null>(null);
  const [testing, setTesting] = useState(false);
  const [more, setMore] = useState(false);
  const { data: providers } = useProviders();
  useEffect(() => { setTestResult(null); }, [node.id]);
  const setConfig = (key: string, value: unknown) => onChange({ ...node, config: { ...node.config, [key]: value } });
  const fields = spec.fields.filter((f) => visible(f, node.config));
  const main = fields.filter((f) => !f.advanced && f.type !== 'model');
  const extra = fields.filter((f) => f.advanced || f.type === 'model');
  const chosen = providers?.items.find((p) => p.id === node.config.model?.providerId);
  const webWarning = spec.needsWeb && chosen && chosen.kind !== 'claude_cli' && chosen.kind !== 'anthropic';

  return (
    <div className="inspector">
      <div className="insp-head">
        <span className={`kind-icon tone-${categoryTone[spec.category]}`} style={{ width: 32, height: 32 }}><WfIcon name={spec.icon} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <input className="insp-name" value={node.name} onChange={(e) => onChange({ ...node, name: e.target.value })} aria-label="步骤名称" />
          <div className="tiny faint">{categoryLabel[spec.category]} · {spec.label}</div>
        </div>
        {node.type !== 'trigger' && <button className="btn btn-ghost btn-icon btn-sm btn-danger" onClick={onDelete} aria-label="删除这一步" title="删除这一步"><Trash2 /></button>}
        {onClose && <button className="btn btn-ghost btn-icon btn-sm sheet-close" onClick={onClose} aria-label="关闭"><X /></button>}
      </div>
      <div className="insp-scroll">
        <p className="small muted">{spec.description}</p>
        {issues.map((m, i) => <div key={i} className="issue"><AlertTriangle size={14} />{m}</div>)}
        {spec.needsWeb && <div className={`hint-box${webWarning ? ' warn' : ''}`}><Globe2 size={14} />{webWarning ? `「${chosen?.name}」不能联网，请在「更多设置」里换成 Claude Code CLI 或 Anthropic API。` : '这一步会联网搜索，通常需要 20 秒到几分钟。'}</div>}
        {node.type === 'trigger' && <p className="small">这一步不需要设置。运行方式和需要填写的内容，在右上角的「流程设置」里调整。</p>}
        {main.map((f) => (
          <Field key={f.key} label={f.label} help={f.help}>
            <ConfigField field={f} value={node.config[f.key]} onChange={(v) => setConfig(f.key, v)} wf={wf} nodeId={node.id} catalog={catalog} config={node.config} />
          </Field>
        ))}
        {node.type !== 'trigger' && (
          <div className="more">
            <button className="more-toggle" onClick={() => setMore(!more)}><ChevronDown size={14} style={{ transform: more ? 'rotate(180deg)' : undefined }} />更多设置</button>
            {more && (
              <div className="col gap-12" style={{ marginTop: 12 }}>
                {extra.map((f) => (
                  <Field key={f.key} label={f.label} help={f.help}>
                    <ConfigField field={f} value={node.config[f.key]} onChange={(v) => setConfig(f.key, v)} wf={wf} nodeId={node.id} catalog={catalog} config={node.config} />
                  </Field>
                ))}
                <Field label="失败时自动重试"><select className="select" style={{ maxWidth: 160 }} value={node.retries ?? 0} onChange={(e) => onChange({ ...node, retries: Number(e.target.value) })}>{[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 0 ? '不重试' : `${n} 次`}</option>)}</select></Field>
                <Field label="这一步失败后"><Segmented value={node.onError ?? 'stop'} onChange={(v) => onChange({ ...node, onError: v })} options={[{ value: 'stop', label: '停止整个流程' }, { value: 'continue', label: '跳过，继续后面的步骤' }]} /></Field>
              </div>
            )}
          </div>
        )}
        <div className="test-box">
          <div className="row between">
            <span className="label row gap-6"><FlaskConical size={14} />试运行这一步</span>
            <button className="btn btn-sm" disabled={testing} onClick={async () => { setTesting(true); try { setTestResult(await onTest()); } finally { setTesting(false); } }}>{testing ? <><Spinner />运行中</> : '运行'}</button>
          </div>
          <p className="tiny faint">使用上一次完整运行时前面步骤的结果。{spec.category === 'action' ? '注意：这一步会真的写入数据。' : ''}</p>
          {testResult && (
            <div style={{ marginTop: 10 }}>
              <div className="row gap-6" style={{ marginBottom: 6 }}><StatusBadge status={testResult.ok ? 'succeeded' : 'failed'} /><span className="tiny faint">{(testResult.durationMs / 1000).toFixed(1)} 秒</span></div>
              {testResult.error ? <div className="step-error">{testResult.error}</div> : <OutputPreview output={testResult.output} spec={spec} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const presets = [
  { label: '每天', make: (h: number, m: number) => `${m} ${h} * * *` },
  { label: '工作日', make: (h: number, m: number) => `${m} ${h} * * 1-5` },
  { label: '每周一', make: (h: number, m: number) => `${m} ${h} * * 1` },
  { label: '每周日', make: (h: number, m: number) => `${m} ${h} * * 0` },
  { label: '每月 1 日', make: (h: number, m: number) => `${m} ${h} 1 * *` },
];

function ScoutCard({ workflow }: { workflow: Workflow }) {
  const ui = useUi();
  const [mission, setMission] = useState(workflow.scout.mission ?? '');
  const save = async (patch: Record<string, unknown>) => {
    try { await api(`/scouts/${workflow.id}`, { method: 'PATCH', body: patch }); await invalidate(`/maps/${workflow.mapId}`, `/workflows/${workflow.id}`); ui.toast('已保存', 'success'); } catch (e) { ui.error(e); }
  };
  return (
    <div className="scout-box">
      <div className="row gap-6"><MapIcon size={14} /><span className="small">这是地图</span><Link href={`/maps/${workflow.mapId}?tab=scouts`} className="link small strong">「{workflow.mapTitle}」</Link><span className="small">的斥候</span></div>
      <Field label="给斥候的额外要求" help="会写进它的研究任务里，例如「只关注中文资料」「侧重工业应用」">
        <textarea className="textarea" rows={2} value={mission} onChange={(e) => setMission(e.target.value)} onBlur={() => mission !== (workflow.scout.mission ?? '') && save({ mission })} />
      </Field>
      <Field label="关注的节点"><NodePicker mapId={workflow.mapId} value={workflow.scout.focusNodeId ?? ''} onChange={(v) => save({ focusNodeId: v && !v.startsWith('{{') ? v : null })} scout={false} /></Field>
    </div>
  );
}

export function WorkflowSettings({ workflow, graph, name, description, trigger, inputs, issues, onChange, onClose }: {
  workflow: Workflow; graph: WfGraph; name: string; description: string; trigger: WfTrigger; inputs: WfInput[]; issues: { nodeId?: string; message: string }[]; onClose?: () => void;
  onChange: (patch: Partial<{ name: string; description: string; trigger: WfTrigger; inputs: WfInput[] }>) => void;
}) {
  const parts = trigger.cron?.split(/\s+/) ?? [];
  const h = parts.length === 5 && /^\d+$/.test(parts[1]) ? Number(parts[1]) : 8;
  const m = parts.length === 5 && /^\d+$/.test(parts[0]) ? Number(parts[0]) : 0;
  const [advanced, setAdvanced] = useState(false);
  const setCron = (cron: string) => onChange({ trigger: { ...trigger, type: 'schedule', cron } });
  const activePreset = presets.find((p) => p.make(h, m) === trigger.cron);
  return (
    <div className="inspector">
      <div className="insp-head"><div className="strong grow">流程设置</div>{onClose && <button className="btn btn-ghost btn-icon btn-sm sheet-close" onClick={onClose} aria-label="关闭"><X /></button>}</div>
      <div className="insp-scroll">
        {workflow.role === 'scout' && <ScoutCard workflow={workflow} />}
        {issues.length > 0 && <div className="col gap-6">{issues.map((i, n) => <div key={n} className="issue"><AlertTriangle size={14} />{i.message}</div>)}</div>}
        <Field label="名称"><input className="input" value={name} onChange={(e) => onChange({ name: e.target.value })} /></Field>
        <Field label="说明"><textarea className="textarea" rows={3} value={description} onChange={(e) => onChange({ description: e.target.value })} /></Field>
        <div className="divider" />
        <Field label="什么时候运行">
          <Segmented value={trigger.type} onChange={(type) => onChange({ trigger: type === 'schedule' ? { type, cron: trigger.cron ?? '0 8 * * *' } : { type } })}
            options={[{ value: 'manual', label: '我点击时' }, { value: 'schedule', label: '按时间自动' }]} />
        </Field>
        {trigger.type === 'schedule' && (
          <>
            <div className="row wrap gap-6">{presets.map((p) => <button key={p.label} className="chip" aria-pressed={activePreset === p} onClick={() => setCron(p.make(h, m))}>{p.label}</button>)}</div>
            <div className="row gap-12">
              <span className="small">时间</span>
              <input className="input" style={{ width: 130 }} type="time" value={`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`} onChange={(e) => {
                const [hh, mm] = e.target.value.split(':').map(Number);
                const preset = activePreset ?? presets[0];
                setCron(preset.make(hh, mm));
              }} />
              <span className="small muted">{describeCron(trigger.cron)}</span>
            </div>
            <p className="tiny faint">SunOS 开着时才会按时运行。别忘了打开顶部的「自动运行」开关。</p>
          </>
        )}
        <div className="divider" />
        <div className="row between"><span className="label">每次运行时需要填写</span><button className="btn btn-ghost btn-sm" onClick={() => { let next = 1; while (inputs.some((input) => input.key === `input${next}`) || isInputKeyConsumed(graph, `input${next}`)) next++; onChange({ inputs: [...inputs, { key: `input${next}`, label: '', type: 'text' }] }); }}><Plus />添加</button></div>
        {!inputs.length && <p className="tiny faint" style={{ marginTop: -6 }}>例如「要研究的网址」「目标」。添加后，后面的步骤可以通过「插入数据」使用它。</p>}
        {inputs.map((input, i) => {
          const set = (patch: Partial<WfInput>) => onChange({ inputs: inputs.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
          return (
            <div key={i} className="input-def">
              <div className="row gap-6">
                <input className="input input-sm grow" placeholder="叫什么，如「文章网址」" value={input.label} onChange={(e) => set({ label: e.target.value })} />
                <select className="select input-sm" style={{ width: 110 }} value={input.type} onChange={(e) => set({ type: e.target.value as WfInput['type'] })}>
                  <option value="text">一行文字</option><option value="textarea">多行文字</option><option value="url">网址</option><option value="number">数字</option><option value="map">选一张地图</option>
                </select>
                <button className="btn btn-ghost btn-icon btn-sm" onClick={() => onChange({ inputs: inputs.filter((_, j) => j !== i) })} aria-label="删除"><X /></button>
              </div>
              <div className="row gap-6">
                <input className="input input-sm grow" placeholder="默认值（可空）" value={input.default ?? ''} onChange={(e) => set({ default: e.target.value })} />
                <label className="row gap-4 tiny" style={{ whiteSpace: 'nowrap' }}><input type="checkbox" checked={Boolean(input.required)} onChange={(e) => set({ required: e.target.checked })} />必须填写</label>
              </div>
            </div>
          );
        })}
        <div className="more">
          <button className="more-toggle" onClick={() => setAdvanced(!advanced)}><ChevronDown size={14} style={{ transform: advanced ? 'rotate(180deg)' : undefined }} />高级</button>
          {advanced && (
            <div className="col gap-12" style={{ marginTop: 12 }}>
              {trigger.type === 'schedule' && <Field label="Cron 表达式" help={`分 时 日 月 周。当前：${describeCron(trigger.cron)}`}><input className="input mono" value={trigger.cron ?? ''} onChange={(e) => setCron(e.target.value)} /></Field>}
              {inputs.length > 0 && <Field label="输入的引用名" help="在代码步骤中用 input.引用名 读取">{inputs.map((input, i) => <div key={i} className="row gap-6"><span className="small" style={{ width: 120 }}>{input.label || '未命名'}</span><input className="input input-sm mono" value={input.key} onChange={(e) => {
                const key = e.target.value.replace(/[^\w]/g, '');
                if (inputs.some((other, j) => j !== i && other.key === key)) return;
                onChange({ inputs: inputs.map((x, j) => (j === i ? { ...x, key } : x)) });
              }} /></div>)}</Field>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function AddStepMenu({ catalog, onAdd, children }: { catalog: NodeTypeSpec[]; onAdd: (type: string) => void; children: (p: { onClick: (e: React.MouseEvent) => void; 'aria-expanded': boolean }) => React.ReactNode }) {
  const groups: [string, string][] = [['ai', 'AI'], ['data', '获取信息'], ['action', '保存与通知'], ['logic', '判断与整理']];
  return <Menu trigger={children} align="start" items={groups.flatMap(([cat, label]) => [
    { heading: label },
    ...catalog.filter((c) => c.category === cat).map((c) => ({ label: c.label, icon: <WfIcon name={c.icon} />, hint: c.needsWeb ? '联网' : undefined, onSelect: () => onAdd(c.type) })),
  ])} />;
}
