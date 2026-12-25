'use client';
import { Brain, CandlestickChart, Compass, Lightbulb } from 'lucide-react';
import Link from 'next/link';
import { Progress, Spinner } from '@/components/ui/misc';
import { timeAgo } from '@/lib/format';
import type { MapKind, MapSummary } from '@/lib/types';

export const mapKinds: Record<MapKind, { label: string; icon: typeof Compass; tone: string; description: string }> = {
  knowledge: { label: '探索', icon: Brain, tone: 'blue', description: '学一个领域、做一个选择、定一个计划、解决一个问题——任何需求都能画成全景' },
  life: { label: '人生规划', icon: Compass, tone: 'amber', description: '愿景 → 生活领域 → 目标与关键结果 → 里程碑 → 行动' },
  mind: { label: '思维导图', icon: Lightbulb, tone: 'purple', description: '围绕一个中心主题自由发散、整理想法' },
  invest: { label: '投资分析', icon: CandlestickChart, tone: 'green', description: '股票、ETF、加密、外汇、债券、商品的深度分析，期权策略，整个组合的风险体检' },
};

export function MapKindIcon({ kind, size = 18 }: { kind: MapKind; size?: number }) {
  const { icon: Icon, tone } = mapKinds[kind];
  return <span className={`kind-icon tone-${tone}`} style={{ width: size + 14, height: size + 14 }}><Icon size={size} /></span>;
}

export function MapCard({ map }: { map: MapSummary }) {
  const kind = mapKinds[map.kind];
  const stats = map.stats;
  const gen = map.meta?.generation as { status?: string; workerActive?: boolean } | undefined;
  return (
    <Link href={`/maps/${map.id}`} className="card card-link map-card">
      <div className="row gap-12">
        <MapKindIcon kind={map.kind} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row gap-6" style={{ minWidth: 0 }}>
            <div className="strong truncate">{map.title}</div>
            {/* A map is listed from the moment it is created; say so while it is still being generated. */}
            {gen?.status === 'running' && gen.workerActive !== false && <span className="badge badge-blue map-gen-badge"><Spinner />生成中</span>}
            {gen?.status === 'running' && gen.workerActive === false && <span className="badge badge-amber map-gen-badge">生成已中断</span>}
            {gen?.status === 'failed' && <span className="badge badge-red map-gen-badge">生成失败</span>}
          </div>
          <div className="tiny faint">{map.kind === 'knowledge' && map.meta?.atlas ? ({ learn: '知识地图', decide: '做选择', plan: '达成目标', solve: '解决问题' } as Record<string, string>)[map.meta.atlas.intent ?? 'learn'] : kind.label} · {timeAgo(map.updatedAt)}更新</div>
        </div>
      </div>
      {map.description && <p className="small muted clamp-2" style={{ marginTop: 10 }}>{map.description}</p>}
      <div className="map-card-foot">
        <Progress value={stats?.percent ?? 0} tone={stats?.percent === 100 ? 'green' : undefined} />
        <div className="row between tiny faint" style={{ marginTop: 6 }}>
          <span>{stats?.percent ?? 0}% 完成</span>
          <span>{stats?.nodes ?? 0} 个节点{stats?.doing ? ` · ${stats.doing} 进行中` : ''}{stats?.dueSoon ? ` · ${stats.dueSoon} 即将到期` : ''}</span>
        </div>
      </div>
    </Link>
  );
}
