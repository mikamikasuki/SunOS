'use client';
import { workspaceFetch } from '@/lib/desktop-fetch';
import {
  Archive, ArchiveRestore, ArrowLeft, Brain, CandlestickChart, Compass, Download, Eye, EyeOff, GitBranch, LayoutGrid, ListTree, MessageSquare, MoreHorizontal, Network, PieChart, Radar, Sparkles, Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ChatPanel } from '@/components/chat/chat-panel';
import { Menu } from '@/components/ui/menu';
import { PageLoading, Progress, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { AtlasView, type AtlasTab } from '@/features/maps/atlas-view';
import { LifeView } from '@/features/maps/life-overview';
import { ConceptReader } from '@/features/maps/concept-reader';
import { CoachPanel, PathsView, ReviewView, WheelView } from '@/features/maps/extras';
import { MapCanvas } from '@/features/maps/map-canvas';
import { mapKinds, MapKindIcon } from '@/features/maps/map-card';
import { NodePanel } from '@/features/maps/node-panel';
import { Outline } from '@/features/maps/outline';
import { ScoutsPanel } from '@/features/maps/scouts';
import { useMapData } from '@/features/maps/use-map';
import { InvestNodePanel } from '@/features/invest/create';
import { InvestView } from '@/features/invest/invest-view';
import { api, invalidate } from '@/lib/api';

type View = 'life' | 'atlas' | 'canvas' | 'outline' | 'wheel' | 'paths' | 'review' | 'scouts' | 'invest';

function MapInner() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const router = useRouter();
  const ui = useUi();
  const mapApi = useMapData(id);
  const { data, error, mutate } = mapApi;
  const [view, setView] = useState<View | null>(null);
  const [atlasTab, setAtlasTab] = useState<AtlasTab>(params.get('tab') === 'scouts' ? 'scouts' : 'overview');
  const [selected, setSelected] = useState<string | null>(params.get('node'));
  const [focusId, setFocusId] = useState<string | null>(params.get('node'));
  const [coachOpen, setCoachOpen] = useState(false);
  const [showLinks, setShowLinks] = useState(true);
  const [hideDone, setHideDone] = useState(false);
  const [title, setTitle] = useState('');
  const [reviewNode, setReviewNode] = useState<string | null>(params.get('review') ? params.get('node') : null);
  const [chat, setChat] = useState<{ open: boolean; seed: string | null; nodeId: string | null }>({ open: false, seed: null, nodeId: null });

  useEffect(() => { if (data) setTitle(data.map.title); }, [data?.map.title]); // eslint-disable-line react-hooks/exhaustive-deps
  // Knowledge maps open on the atlas; other maps on the canvas. Scout links open the scouts tab.
  useEffect(() => {
    if (!data || view) return;
    if (data.map.kind === 'invest') setView('invest');
    else if (params.get('tab') === 'scouts') setView(data.map.kind === 'knowledge' ? 'atlas' : 'scouts');
    else setView(data.map.kind === 'knowledge' ? 'atlas' : data.map.kind === 'life' ? 'life' : 'canvas');
  }, [data, view, params]);
  // Keep polling while the atlas is still being generated.
  const generating = data?.map.meta.generation?.status === 'running';
  useEffect(() => {
    if (!generating) return;
    const t = setInterval(() => void mutate(), 2500);
    return () => clearInterval(t);
  }, [generating, mutate]);

  // A new selection (or none) replaces the node the chat was opened about, so 「这个节点」 always means what is selected now.
  const releaseChatNode = useCallback((nodeId: string | null) => setChat((c) => (c.nodeId && c.nodeId !== nodeId ? { ...c, nodeId: null } : c)), []);
  const select = useCallback((nodeId: string | null) => { setSelected(nodeId); releaseChatNode(nodeId); if (nodeId) setCoachOpen(false); }, [releaseChatNode]);
  const openNode = useCallback((nodeId: string, review?: boolean) => {
    setSelected(nodeId); releaseChatNode(nodeId); setFocusId(nodeId); setCoachOpen(false);
    if (review) setReviewNode(nodeId);
    if (view === 'wheel' || view === 'paths' || view === 'review' || view === 'scouts' || view === 'life') setView(data?.map.kind === 'knowledge' ? 'atlas' : 'canvas');
  }, [view, data?.map.kind, releaseChatNode]);
  const ask = useCallback((seed: string, nodeId?: string) => setChat({ open: true, seed, nodeId: nodeId ?? null }), []);

  const highlight = useMemo(() => {
    if (!hideDone || !data) return new Set<string>();
    return new Set(data.nodes.filter((n) => n.status !== 'done').map((n) => n.id));
  }, [hideDone, data]);

  if (error) return <div className="page"><div className="page-inner"><p style={{ color: 'var(--red)' }}>{error.message}</p><Link href="/maps" className="btn" style={{ marginTop: 12 }}>返回探图</Link></div></div>;
  if (!data || !view) return <PageLoading />;

  const { map } = data;
  const knowledge = map.kind === 'knowledge';
  const invest = map.kind === 'invest';
  const root = data.nodes.find((n) => !n.parentId);
  const percent = root?.progress?.total ? Math.round((root.progress.done / root.progress.total) * 100) : 0;
  const selectedNode = data.nodes.find((n) => n.id === selected) ?? null;
  // The node the chat is about (sent as context.nodeId), shown in the panel header so 「这个节点」 has a visible referent.
  const chatNode = data.nodes.find((n) => n.id === (chat.nodeId ?? selected)) ?? null;
  const views: { value: View; label: string; icon: React.ReactNode }[] = [
    ...(invest ? [{ value: 'invest' as View, label: '分析台', icon: <CandlestickChart size={14} /> }] : []),
    ...(knowledge ? [{ value: 'atlas' as View, label: '全景', icon: <LayoutGrid size={14} /> }] : []),
    ...(map.kind === 'life' ? [{ value: 'life' as View, label: '概览', icon: <LayoutGrid size={14} /> }] : []),
    { value: 'canvas', label: '脑图', icon: <Network size={14} /> },
    { value: 'outline', label: '大纲', icon: <ListTree size={14} /> },
    ...(map.kind === 'life' ? [{ value: 'wheel' as View, label: '平衡轮', icon: <PieChart size={14} /> }, { value: 'paths' as View, label: '人生路径', icon: <Compass size={14} /> }] : []),
    ...(knowledge ? (!map.meta.atlas?.intent || map.meta.atlas.intent === 'learn' ? [{ value: 'review' as View, label: '复习', icon: <Brain size={14} /> }] : []) : invest ? [] : [{ value: 'scouts' as View, label: '斥候', icon: <Radar size={14} /> }]),
  ];

  const exportMd = async () => {
    try {
      const res = await workspaceFetch(`/api/maps/${map.id}/export`);
      if (!res.ok) throw new Error(`导出失败（HTTP ${res.status}），请重试`);
      const blob = new Blob([await res.text()], { type: 'text/markdown' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${map.title}.md`;
      try { a.click(); } finally { URL.revokeObjectURL(a.href); }
    } catch (e) { ui.error(e); }
  };
  const remove = async () => {
    if (!(await ui.confirm({ title: `删除「${map.title}」？`, message: `${data.nodes.length} 个节点、笔记和这张地图的斥候将被永久删除，关联的待办会保留。`, danger: true, confirmLabel: '永久删除' }))) return;
    try { await api(`/maps/${map.id}`, { method: 'DELETE' }); await invalidate('/maps', '/dashboard', '/workflows'); router.push('/maps'); } catch (e) { ui.error(e); }
  };

  const readerView = view === 'atlas' || ((view === 'canvas' || view === 'outline') && knowledge);
  const panel = invest && selectedNode && (view === 'canvas' || view === 'outline')
    ? <InvestNodePanel key={selectedNode.id} detail={data} node={selectedNode} onClose={() => select(null)} onChanged={() => void mutate()} />
    : coachOpen ? <CoachPanel detail={data} api={mapApi} onClose={() => setCoachOpen(false)} onSelect={openNode} />
    : selectedNode && (view === 'canvas' || view === 'outline' || view === 'atlas')
      ? readerView
        ? <ConceptReader key={selectedNode.id} detail={data} node={selectedNode} api={mapApi} onClose={() => select(null)} onOpen={openNode} onAsk={ask} autoReview={reviewNode === selectedNode.id} />
        : <NodePanel key={selectedNode.id} detail={data} node={selectedNode} api={mapApi} onClose={() => select(null)} onSelect={openNode} autoReview={reviewNode === selectedNode.id} />
      : null;

  const suggestions = invest
    ? ['用这些数据，这个标的现在最大的风险是什么？', '估值里哪个假设最关键？', '帮我建一个每周检查论点的流程', '把需要跟踪的数据点加进待办']
    : knowledge
    ? ['我完全是新手，应该按什么顺序学？', '用孙学的思路看，学这个领域最大的机会在哪？', '派一个斥候每周帮我追踪这个领域的新进展', '帮我把还没掌握的知识点排个两周的学习计划']
    : map.kind === 'life'
      ? ['按孙学「先自由后财富」，我现在最该先做什么？', '派一个斥候帮我研究这个目标的可行路径', '哪些目标可能会锁死我的选择权？', '把下周要做的事加进待办']
      : ['帮我把这些想法归类', '还有哪些角度没想到？', '用孙学找出里面最有价值的机会'];

  return (
    <div className="map-page">
      <div className="toolbar map-toolbar">
        <Link href="/maps" className="btn btn-ghost btn-icon btn-sm" aria-label="返回"><ArrowLeft /></Link>
        <MapKindIcon kind={map.kind} size={14} />
        <input className="map-title-input" style={{ width: `${Math.min(Math.max([...title].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 15.5 : 8.5), 18), 100), 460)}px` }} value={title}
          onChange={(e) => setTitle(e.target.value)} onBlur={() => { const next = title.trim(); if (!next) setTitle(map.title); else if (next !== map.title) void mapApi.patchMap({ title: next }); else setTitle(map.title); }} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
        <span className="badge hide-mobile">{knowledge && map.meta.atlas?.intent && map.meta.atlas.intent !== 'learn' ? '探索' : mapKinds[map.kind].label}</span>
        {!invest && <div className="map-progress hide-mobile" title={`${root?.progress?.done ?? 0}/${root?.progress?.total ?? 0} 项完成`}>
          <Progress value={percent} tone={percent === 100 ? 'green' : undefined} /><span className="tiny faint">{percent}%</span>
        </div>}
        <div className="grow" />
        <div className="seg view-seg">
          {views.map((v) => <button key={v.value} aria-pressed={view === v.value} aria-label={v.label} title={v.label} onClick={() => setView(v.value)}>{v.icon}<span className="hide-mobile">{v.label}</span></button>)}
        </div>
        {!invest && <button className={`btn btn-sm ${coachOpen ? 'btn-soft' : ''}`} aria-label="AI 教练" aria-pressed={coachOpen} onClick={() => { setCoachOpen(!coachOpen); setSelected(null); }}><Sparkles /><span className="hide-mobile">AI 教练</span></button>}
        <button className={`btn btn-sm ${chat.open ? 'btn-soft' : ''}`} aria-label="对话" aria-pressed={chat.open} onClick={() => setChat({ open: !chat.open, seed: null, nodeId: selected })}><MessageSquare /><span className="hide-mobile">对话</span></button>
        <Menu trigger={(p) => <button className="btn btn-ghost btn-icon btn-sm" {...p} aria-label="更多"><MoreHorizontal /></button>} items={[
          ...(knowledge ? [{ label: '斥候', icon: <Radar />, onSelect: () => { setView('atlas'); setAtlasTab('scouts'); } }] : []),
          { label: hideDone ? '显示已完成' : '弱化已完成', icon: hideDone ? <Eye /> : <EyeOff />, onSelect: () => setHideDone(!hideDone) },
          ...(map.kind !== 'mind' ? [{ label: showLinks ? '隐藏关联线' : '显示关联线', icon: <GitBranch />, onSelect: () => setShowLinks(!showLinks) }] : []),
          { label: '导出 Markdown', icon: <Download />, onSelect: exportMd },
          { separator: true },
          map.archived
            ? { label: '取消归档', icon: <ArchiveRestore />, onSelect: () => { void mapApi.patchMap({ archived: false }); } }
            : { label: '归档', icon: <Archive />, onSelect: async () => { if (await mapApi.patchMap({ archived: true })) { ui.toast('已归档'); router.push('/maps'); } } },
          { label: '删除地图', icon: <Trash2 />, danger: true, onSelect: remove },
        ]} />
      </div>
      <div className={`map-body${panel ? ` with-panel${readerView && !coachOpen ? ' wide-panel' : ''}` : ''}`}>
        <div className="map-main">
          {map.kind === 'life' && view !== 'life' && map.meta.generation?.status === 'running' && (
            <button className="gen-strip" onClick={() => setView('life')}><Spinner />正在调研并生成这张人生规划，节点会陆续出现；概览页能看到进度</button>
          )}
          {map.kind === 'mind' && map.meta.generation?.status === 'running' && <div className="gen-strip"><Spinner />正在生成这张思维导图，可以先离开，它已经在地图列表里</div>}
          {map.kind === 'mind' && map.meta.generation?.status === 'failed' && <div className="gen-strip gen-strip-failed">生成失败：{map.meta.generation.error ?? '未知原因'}。可以删掉这张地图后重新生成。</div>}
          {view === 'invest' && <InvestView detail={data} onRefresh={() => void mutate()} />}
          {view === 'life' && <LifeView detail={data} onAsk={(q) => ask(q)} onRefresh={() => void mutate()} />}
          {view === 'atlas' && <AtlasView detail={data} api={mapApi} tab={atlasTab} onTab={setAtlasTab} onOpen={openNode} onAsk={(q) => ask(q)} onRefresh={() => void mutate()} />}
          {view === 'canvas' && <MapCanvas detail={data} api={mapApi} selected={selected} onSelect={select} focusId={focusId} showLinks={showLinks} highlight={highlight} />}
          {view === 'outline' && <Outline detail={data} api={mapApi} selected={selected} onSelect={select} hideDone={hideDone} />}
          {view === 'wheel' && <WheelView detail={data} api={mapApi} />}
          {view === 'paths' && <PathsView detail={data} api={mapApi} onApplied={() => setView('canvas')} />}
          {view === 'review' && <ReviewView detail={data} onOpen={openNode} />}
          {view === 'scouts' && <div className="extra-view"><div className="extra-inner"><ScoutsPanel detail={data} onAsk={(q) => ask(q)} /></div></div>}
        </div>
        {panel}
      </div>
      <ChatPanel open={chat.open} onClose={() => setChat({ ...chat, open: false })} title={`地图「${map.title}」${chatNode ? ` · 选中「${chatNode.title}」` : ''}`} seed={chat.seed}
        context={{ mapId: map.id, nodeId: chat.nodeId ?? selected }} suggestions={suggestions} onApplied={() => { void mutate(); void invalidate(`/maps/${map.id}/scouts`); }} />
    </div>
  );
}

export default function MapPage() {
  return <Suspense fallback={<PageLoading />}><MapInner /></Suspense>;
}
