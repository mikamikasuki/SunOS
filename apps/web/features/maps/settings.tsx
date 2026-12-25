'use client';
import { TabList } from '@/components/tab-list';
import { useState } from 'react';
import { Empty, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';

interface SectionSpec { id: string; label: string; description: string; common: boolean; enabled: boolean }
interface Pack { id: string; label: string; description: string; sectionSpecs: SectionSpec[] }

/** Per-domain choice of which 深入板块 a knowledge map generates. */
export function ExploreSettingsSection() {
  const { data, error, mutate } = useApi<{ items: Pack[] }>('/maps/packs');
  const [active, setActive] = useState('health');
  const [saving, setSaving] = useState(false);
  const ui = useUi();
  const pack = data?.items.find((p) => p.id === active) ?? data?.items[0];

  const toggle = async (id: string, on: boolean) => {
    if (!pack) return;
    const disabled = pack.sectionSpecs.filter((s) => (s.id === id ? !on : !s.enabled)).map((s) => s.id);
    setSaving(true);
    try { await api(`/maps/packs/${pack.id}/sections`, { method: 'PUT', body: { disabled } }); invalidate('/maps/packs'); }
    catch (e) { ui.error(e); }
    finally { setSaving(false); }
  };

  return (
    <section className="settings-section">
      <h2>探图板块</h2>
      <p>知识地图除了分支，还会按领域生成一组深入板块。关掉用不上的板块，生成会更快，篇幅也留给你关心的部分；改动只影响之后新建的地图。</p>
      {!data && !error && <div className="row gap-6 muted small"><Spinner />正在读取领域列表</div>}
      {error && <Empty compact title="读取领域列表失败" action={<button className="btn btn-sm" onClick={() => mutate()}>重试</button>}>{(error as Error).message}</Empty>}
      <TabList className="row wrap gap-6" role="tablist" aria-label="领域">
        {data?.items.map((p) => (
          <button key={p.id} role="tab" aria-selected={pack?.id === p.id} className={`chip${pack?.id === p.id ? ' chip-active' : ''}`} onClick={() => setActive(p.id)}>{p.label}</button>
        ))}
      </TabList>
      {pack && (
        <div className="card" style={{ marginTop: 12, padding: '4px 16px' }}>
          {pack.sectionSpecs.map((s) => (
            <div key={s.id} className="row between" style={{ padding: '10px 0', borderBottom: '1px solid var(--border)', gap: 16 }}>
              <div className="grow">
                <div className="strong small">{s.label}{s.common && <span className="badge" style={{ marginLeft: 6 }}>通用</span>}</div>
                <div className="tiny muted">{s.description}</div>
              </div>
              <Switch checked={s.enabled} disabled={saving || (s.enabled && pack.sectionSpecs.filter((x) => x.enabled).length === 1)} onChange={(v) => toggle(s.id, v)} label={`${s.enabled ? '关闭' : '开启'}「${s.label}」`} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
