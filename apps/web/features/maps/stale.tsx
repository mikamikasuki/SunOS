'use client';
import { History } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { MapDetail } from '@/lib/types';

/**
 * 结论过期提醒: shown on a map whose conclusions are older than they should be trusted for (90 days for decisions and
 * plans that rest on current conditions, a year for learning maps). Re-checking runs the 真实反馈 research again.
 */
export function StaleBanner({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const f = detail.freshness;
  if (!f?.stale) return null;
  const recheck = async () => {
    setBusy(true);
    try { await api(`/maps/${detail.map.id}/reality`, { body: {} }); ui.toast('已开始重新核实真实反馈，完成后结论会更新', 'success'); onRefresh(); }
    catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <div className="risk-box stale-banner">
      <History size={14} />
      <div className="grow small"><b>这张地图的结论已经 {f.ageDays} 天了</b>（超过 {f.limitDays} 天建议重新核实）。{f.reason}，用它做决定前先重新核实。</div>
      <button className="btn btn-sm" onClick={recheck} disabled={busy}>{busy ? <Spinner /> : null}重新核实</button>
    </div>
  );
}
