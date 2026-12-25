'use client';
import { Archive, Map as MapIcon, Newspaper, Plus, Search, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Empty, Segmented, Skeleton } from '@/components/ui/misc';
import { CreateMapDialog } from '@/features/maps/create-dialog';
import { MapCard, mapKinds } from '@/features/maps/map-card';
import { ScreenerCard } from '@/features/invest/screener';
import { CommonFactorsCard } from '@/features/maps/common-factors';
import { useApi } from '@/lib/api';
import type { MapKind, MapSummary } from '@/lib/types';

function MapsInner() {
  const params = useSearchParams();
  const router = useRouter();
  const [archived, setArchived] = useState(false);
  const [polling, setPolling] = useState(false);
  // While any map is still being generated, refresh the list so its title and status catch up.
  const { data, isLoading } = useApi<{ items: MapSummary[] }>(`/maps${archived ? '?archived=true' : ''}`, { refreshInterval: polling ? 4000 : 0 });
  useEffect(() => { setPolling(Boolean(data?.items.some((m) => m.meta?.generation?.status === 'running'))); }, [data]);
  const [filter, setFilter] = useState<'all' | MapKind>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [initialKind, setInitialKind] = useState<MapKind>('knowledge');

  useEffect(() => { if (params.get('new') === '1') { setOpen(true); router.replace('/maps'); } }, [params, router]);

  const items = (data?.items ?? []).filter((m) => (filter === 'all' || m.kind === filter) && (!query || m.title.toLowerCase().includes(query.toLowerCase())));
  const start = (kind: MapKind) => { setInitialKind(kind); setOpen(true); };

  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-header maps-header">
          <div>
            <h1>探图</h1>
            <p>把人生目标、想学的知识和投资问题画成地图：拆解、追踪、深入，并让 AI 帮你找到下一步。</p>
          </div>
          <button className="btn btn-primary" onClick={() => start('knowledge')}><Plus />新建地图</button>
        </div>

        {!archived && <CommonFactorsCard mapCount={(data?.items ?? []).filter((m) => m.kind === 'knowledge' || m.kind === 'life').length} />}
        <div className="starter-grid">
          {(Object.keys(mapKinds) as MapKind[]).map((k) => {
            const { icon: Icon, label, description, tone } = mapKinds[k];
            return (
              <button key={k} className={`card card-link starter tone-border-${tone}`} onClick={() => start(k)}>
                <span className={`kind-icon tone-${tone}`} style={{ width: 38, height: 38 }}><Icon size={20} /></span>
                <div style={{ minWidth: 0 }}>
                  <div className="strong row gap-6">{label}<Sparkles size={13} className="faint" /></div>
                  <div className="tiny muted clamp-2">{description}</div>
                </div>
              </button>
            );
          })}
          <Link href="/maps/brief" className="card card-link starter tone-border-amber">
            <span className="kind-icon tone-amber" style={{ width: 38, height: 38 }}><Newspaper size={20} /></span>
            <div style={{ minWidth: 0 }}>
              <div className="strong row gap-6">孙学日报</div>
              <div className="tiny muted clamp-2">AI 实验室、红杉、a16z、YC、论文、GitHub、Hacker News 和顶尖研报里今天最值得知道的事</div>
            </div>
          </Link>
        </div>

        <div className="row wrap between" style={{ margin: '26px 0 14px' }}>
          <Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: '全部' }, { value: 'knowledge', label: '探索' }, { value: 'life', label: '人生规划' }, { value: 'mind', label: '思维导图' }, { value: 'invest', label: '投资分析' }]} />
          <div className="row">
            <div className="input-group" style={{ width: 220 }}><Search /><input className="input input-sm" placeholder="搜索地图" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
            <button className={`btn btn-sm ${archived ? 'btn-soft' : 'btn-ghost'}`} onClick={() => setArchived(!archived)}><Archive />{archived ? '查看进行中' : '已归档'}</button>
          </div>
        </div>

        {filter === 'invest' && <ScreenerCard />}
        {isLoading && !data && <div className="tile-grid">{[0, 1, 2].map((i) => <Skeleton key={i} height={150} />)}</div>}
        {data && !items.length && (
          <div className="card">
            <Empty icon={<MapIcon />} title={archived ? '没有归档的地图' : query || filter !== 'all' ? '没有匹配的地图' : '还没有地图'}
              action={!archived && <button className="btn btn-primary" onClick={() => start('knowledge')}><Sparkles />用 AI 生成第一张</button>}>
              {!archived && '告诉 AI 你想学什么或想成为什么样的人，它会生成一张带路线、资源和行动的地图。'}
            </Empty>
          </div>
        )}
        <div className="tile-grid">{items.map((m) => <MapCard key={m.id} map={m} />)}</div>
      </div>
      <CreateMapDialog open={open} onClose={() => setOpen(false)} initialKind={initialKind} />
    </div>
  );
}

export default function MapsPage() {
  return <Suspense><MapsInner /></Suspense>;
}
