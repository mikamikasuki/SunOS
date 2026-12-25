'use client';
import { Clock, ExternalLink, Globe2, MessageSquare, Play, Radar, Settings2 } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { Empty, Field, Markdown, Segmented, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { StatusBadge } from '@/features/workflows/runs';
import { RunDialog } from '@/features/workflows/run-dialog';
import { WfIcon } from '@/features/workflows/icons';
import { api, invalidate, useApi } from '@/lib/api';
import { describeCron, timeAgo } from '@/lib/format';
import type { MapDetail, Scout, ScoutTemplate } from '@/lib/types';

function DispatchDialog({ template, detail, onClose }: { template: ScoutTemplate | null; detail: MapDetail; onClose: () => void }) {
  const ui = useUi();
  const [focus, setFocus] = useState('');
  const [mission, setMission] = useState('');
  const [when, setWhen] = useState<'default' | 'manual' | 'daily' | 'weekly'>('default');
  const [busy, setBusy] = useState(false);
  const options = useMemo(() => {
    const byParent = new Map<string | null, MapDetail['nodes']>();
    for (const n of detail.nodes) byParent.set(n.parentId, [...(byParent.get(n.parentId) ?? []), n]);
    const out: { id: string; label: string }[] = [];
    const walk = (p: string | null, d: number) => { for (const n of (byParent.get(p) ?? []).sort((a, b) => a.position - b.position)) { out.push({ id: n.id, label: `${'　'.repeat(d)}${n.title}` }); if (d < 2) walk(n.id, d + 1); } };
    walk(null, 0);
    return out;
  }, [detail.nodes]);
  if (!template) return null;
  const schedule = when === 'default' ? undefined : when === 'manual' ? null : when === 'daily' ? '0 8 * * *' : '0 9 * * 1';
  const submit = async () => {
    setBusy(true);
    try {
      await api(`/maps/${detail.map.id}/scouts`, { body: { templateId: template.id, focusNodeId: focus || null, mission, ...(schedule !== undefined ? { schedule } : {}) } });
      await invalidate(`/maps/${detail.map.id}/scouts`, '/workflows');
      ui.toast(`已派出「${template.name}」`, 'success');
      onClose();
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title={<span className="row"><WfIcon name={template.icon} />派出「{template.name}」</span>} description={template.description}
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={busy || (template.needsFocus && !focus)} onClick={submit}>{busy ? <Spinner /> : <Radar />}派出</button></>}>
      <Field label={template.needsFocus ? '要深挖哪个节点' : '关注哪个部分（可选）'} help={template.needsFocus ? undefined : '不选则关注整张地图'}>
        <select className="select" value={focus} onChange={(e) => setFocus(e.target.value)}>
          <option value="">{template.needsFocus ? '请选择…' : '整张地图'}</option>
          {options.slice(1).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </Field>
      <Field label="额外要求（可选）" help="例如「只看中文资料」「侧重商业应用」「每次最多 5 条」">
        <textarea className="textarea" rows={2} value={mission} onChange={(e) => setMission(e.target.value)} />
      </Field>
      <Field label="什么时候出发">
        <Segmented value={when} onChange={setWhen} options={[
          { value: 'default', label: template.trigger.type === 'schedule' ? `默认（${describeCron(template.trigger.cron)}）` : '默认（手动）' },
          { value: 'manual', label: '我点击时' }, { value: 'daily', label: '每天 8:00' }, { value: 'weekly', label: '每周一 9:00' },
        ]} />
      </Field>
      <div className="col gap-4">
        <div className="label">它会这样做</div>
        <ol className="tight small">{template.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        {template.usesWeb && <div className="hint-box"><Globe2 size={14} />会联网搜索，需要 Claude Code CLI 或 Anthropic 模型。可以在派出后的流程里调整每一步。</div>}
      </div>
    </Dialog>
  );
}

function ScoutCard({ scout, mapId, onAsk }: { scout: Scout; mapId: string; onAsk: (q: string) => void }) {
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [inputs, setInputs] = useState<ScoutTemplate['inputs'] | null>(null);
  const { data: templates } = useApi<{ items: ScoutTemplate[] }>('/scouts/templates');
  const template = templates?.items.find((t) => t.id === scout.templateId);
  const run = async (input: Record<string, string> = {}): Promise<boolean> => {
    setRunning(true);
    try { await api(`/workflows/${scout.id}/run`, { body: { input } }); ui.toast('斥候已出发，完成后结果会写回地图并发到收件箱', 'success'); setTimeout(() => void invalidate(`/maps/${mapId}`), 4000); return true; }
    catch (e) { ui.error(e); return false; } finally { setRunning(false); }
  };
  const toggle = async (enabled: boolean) => {
    try { await api(`/workflows/${scout.id}/enabled`, { method: 'PATCH', body: { enabled } }); await invalidate(`/maps/${mapId}/scouts`); } catch (e) { ui.error(e); }
  };
  const status = scout.lastRun?.status;
  return (
    <div className="card scout-card">
      <div className="row gap-12">
        <span className={`kind-icon tone-teal${status === 'running' ? ' pulse' : ''}`} style={{ width: 38, height: 38 }}><WfIcon name={scout.icon} size={18} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong truncate">{scout.name}</div>
          <div className="tiny muted truncate">{template?.tagline ?? scout.description}{scout.focusTitle ? ` · 关注「${scout.focusTitle}」` : ''}</div>
        </div>
        {scout.trigger.type === 'schedule' && <Switch checked={scout.enabled} onChange={toggle} label="自动出发" />}
      </div>
      {scout.mission && <div className="tiny muted" style={{ marginTop: 8 }}>要求：{scout.mission}</div>}
      <div className="scout-meta">
        <span><Clock size={12} />{scout.trigger.type === 'schedule' ? (scout.enabled ? `${describeCron(scout.trigger.cron)}${scout.nextRunAt ? `，下次 ${timeAgo(scout.nextRunAt)}` : ''}` : '自动出发已暂停') : '手动出发'}</span>
        {status && <StatusBadge status={status} />}
        {scout.lastRunAt && <span>{timeAgo(scout.lastRunAt)}</span>}
        <span>已带回 {scout.found} 个发现</span>
      </div>
      {scout.lastRun?.status === 'failed' && scout.lastRun.error && <div className="step-error" style={{ marginTop: 8 }}>{scout.lastRun.error}</div>}
      {scout.lastReport && (
        <div className="scout-report">
          <button className="link small" onClick={() => setOpen(!open)}>{open ? '收起最新报告' : `最新报告：${scout.lastReport.title}`}</button>
          {open && <div style={{ marginTop: 8 }}><Markdown>{scout.lastReport.excerpt + (scout.lastReport.excerpt.length >= 600 ? '…' : '')}</Markdown><Link href={`/inbox?id=${scout.lastReport.id}`} className="link tiny">在收件箱查看全文 <ExternalLink size={11} style={{ display: 'inline' }} /></Link></div>}
        </div>
      )}
      <div className="row gap-6 wrap" style={{ marginTop: 12 }}>
        <button className="btn btn-primary btn-sm" disabled={running || status === 'running'} onClick={() => (template?.inputs.length ? setInputs(template.inputs) : run())}>{running || status === 'running' ? <Spinner /> : <Play />}{status === 'running' ? '探索中' : '立即出发'}</button>
        <Link href={`/workflows/${scout.id}`} className="btn btn-sm"><Settings2 />查看和编辑流程</Link>
        <button className="btn btn-ghost btn-sm" onClick={() => onAsk(`调整斥候「${scout.name}」：`)}><MessageSquare />用对话调整</button>
      </div>
      <RunDialog open={Boolean(inputs)} inputs={inputs ?? []} onClose={() => setInputs(null)} onRun={run} />
    </div>
  );
}

/** Scouts are workflows attached to this map that explore on their own. */
export function ScoutsPanel({ detail, onAsk }: { detail: MapDetail; onAsk: (q: string) => void }) {
  const { data } = useApi<{ items: Scout[] }>(`/maps/${detail.map.id}/scouts`, { refreshInterval: (d) => (d?.items.some((s) => s.lastRun?.status === 'running') ? 3000 : 0) });
  const { data: templates } = useApi<{ items: ScoutTemplate[] }>('/scouts/templates');
  const [picked, setPicked] = useState<ScoutTemplate | null>(null);
  return (
    <div className="col gap-24">
      <div>
        <div className="row between wrap gap-12" style={{ marginBottom: 12 }}>
          <div><h3 style={{ fontSize: 16 }}>我的斥候</h3><p className="small muted">斥候是会自己出去探索的流程：联网研究、深挖分支、找资料、追踪前沿，把发现写回这张地图。</p></div>
          <button className="btn" onClick={() => onAsk('我想派一个斥候，帮我')}><MessageSquare />用对话创建斥候</button>
        </div>
        {data && !data.items.length && <div className="card"><Empty compact icon={<Radar />} title="还没有派出斥候">从下面选一种，或者用对话描述你想让它做什么。</Empty></div>}
        <div className="scout-grid">{data?.items.map((s) => <ScoutCard key={s.id} scout={s} mapId={detail.map.id} onAsk={onAsk} />)}</div>
      </div>
      <div>
        <h3 style={{ fontSize: 16, marginBottom: 12 }}>派出新的斥候</h3>
        <div className="scout-grid">
          {templates?.items.map((t) => (
            <button key={t.id} className="card card-link scout-template" onClick={() => setPicked(t)}>
              <div className="row gap-12"><span className="kind-icon tone-teal" style={{ width: 34, height: 34 }}><WfIcon name={t.icon} size={17} /></span><div className="grow"><div className="strong">{t.name}</div><div className="tiny muted">{t.tagline}</div></div></div>
              <div className="row gap-6 wrap" style={{ marginTop: 10 }}>
                <span className="badge">{t.trigger.type === 'schedule' ? describeCron(t.trigger.cron) : '手动出发'}</span>
                {t.usesWeb && <span className="badge badge-blue"><Globe2 />联网</span>}
                {t.needsFocus && <span className="badge">需选节点</span>}
              </div>
            </button>
          ))}
        </div>
      </div>
      <DispatchDialog template={picked} detail={detail} onClose={() => setPicked(null)} />
    </div>
  );
}
