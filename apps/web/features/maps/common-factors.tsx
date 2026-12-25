'use client';
import { Network } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';

interface Factor { kind: string; factor: string; maps: { id: string; title: string; quote: string }[]; implication: string; move: string }
interface Result { factors: Factor[]; dropped: number; mapCount: number; at: string; duplicates?: string[] }

/**
 * 你的地图之间的共同点: a constraint, assumption, resource or risk that recurs across maps (server:
 * thinking/common-factors.ts). Each factor quotes every map it names; candidates without such quotes are dropped.
 */
export function CommonFactorsCard({ mapCount }: { mapCount: number }) {
  const ui = useUi();
  const { data } = useApi<{ result: Result | null }>('/maps-common');
  const [busy, setBusy] = useState(false);
  if (mapCount < 2) return null;
  const run = async () => {
    setBusy(true);
    try { await api('/maps-common', { body: {} }); await invalidate('/maps-common'); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const r = data?.result;
  return (
    <section className="card card-pad" style={{ marginBottom: 16 }}>
      <div className="row between gap-8 wrap">
        <h3 className="sec-h" style={{ margin: 0 }}><Network size={16} />你的地图之间的共同点</h3>
        <button className="btn btn-sm" onClick={run} disabled={busy}>{busy ? <Spinner /> : null}{busy ? '正在找，约半分钟' : r ? '重新找' : '找一找'}</button>
      </div>
      {!r && <p className="small muted" style={{ marginTop: 8 }}>同一个瓶颈常常藏在好几件事后面：时间、钱、同一项能力、同一个人。找出它，改善一处能同时推进几件事。</p>}
      {r && !r.factors.length && <p className="small muted" style={{ marginTop: 8 }}>在 {r.mapCount} 张地图里没有找到确实相同的约束、假设、资源或风险。</p>}
      {r && r.factors.length > 0 && <div className="col gap-10" style={{ marginTop: 10 }}>{r.factors.map((f, i) => (
        <div key={i} className="digest-item">
          <div className="small strong"><span className="badge">{f.kind}</span> {f.factor}</div>
          <ul className="tight tiny muted" style={{ marginTop: 4 }}>{f.maps.map((m) => <li key={m.id}><Link href={`/maps/${m.id}`}>「{m.title}」</Link>：「{m.quote}」</li>)}</ul>
          {f.implication && <div className="small" style={{ marginTop: 4 }}>{f.implication}</div>}
          {f.move && <div className="small" style={{ marginTop: 2 }}><b>这个月：</b>{f.move}</div>}
        </div>
      ))}</div>}
      {r && <p className="tiny faint" style={{ marginTop: 8 }}>{r.at.slice(0, 10)} 对照了 {r.mapCount} 张地图。{r.dropped ? `另有 ${r.dropped} 个候选只出现在一张地图里或引用不到原话，已去掉。` : ''}{r.duplicates?.length ? `「${r.duplicates.join('」「')}」和另一张地图几乎一样，没有参与对照。` : ''}</p>}
    </section>
  );
}
