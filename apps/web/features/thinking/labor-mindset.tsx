'use client';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';

export interface LaborHorizon { outcome: string; evidence: number[]; estimated: boolean }
export interface LaborMindset {
  question: string; at: string; choice: string; reasoning: string;
  traits: { id: string; name: string; how: string }[];
  horizons: { y1: LaborHorizon; y3: LaborHorizon; y5: LaborHorizon };
  betterChoice: string;
  mistakes: { lens: string; what: string }[];
  lesson: string;
  evidenceList?: string[];
}
type Stored = LaborMindset | { status: 'failed'; error: string; at: string };

const isResult = (d: Stored | null | undefined): d is LaborMindset => Boolean(d && 'choice' in d);

function Horizon({ label, h, evidenceList }: { label: string; h: LaborHorizon; evidenceList?: string[] }) {
  const cited = h.evidence.map((n) => evidenceList?.[n - 1]).filter(Boolean);
  return (
    <div className="labor-horizon">
      <div className="labor-horizon-h">{label}</div>
      <div className="small">{h.outcome}</div>
      {/* A projection is not a fact: say what it rests on, or that its figures are estimates. */}
      <div className="tiny labor-basis">{cited.length ? `依据：${cited.join('；')}` : h.estimated ? '其中的数字是估计，没有直接数据' : '推断，没有直接依据'}</div>
    </div>
  );
}

export function LaborMindsetView({ data }: { data: LaborMindset }) {
  return (
    <div className="labor-body">
      <div className="label">按力工思维，他会这样选</div>
      <div className="strong" style={{ lineHeight: 1.5 }}>{data.choice}</div>
      <div className="small" style={{ marginTop: 4 }}>{data.reasoning}</div>
      <div className="label" style={{ marginTop: 12 }}>依据的力工思维特征</div>
      <ul className="tight labor-traits">{data.traits.map((t) => <li key={t.id}><span className="labor-chip">{t.name}</span> {t.how}</li>)}</ul>
      <div className="label" style={{ marginTop: 12 }}>推演</div>
      <div className="labor-horizons">
        <Horizon label="1 年后" h={data.horizons.y1} evidenceList={data.evidenceList} />
        <Horizon label="3 年后" h={data.horizons.y3} evidenceList={data.evidenceList} />
        <Horizon label="5 年后" h={data.horizons.y5} evidenceList={data.evidenceList} />
      </div>
      <div className="label" style={{ marginTop: 12 }}>更好的选择</div>
      <div className="small">{data.betterChoice}</div>
      <div className="label" style={{ marginTop: 12 }}>错在哪里</div>
      <ul className="tight labor-mistakes">{data.mistakes.map((m) => <li key={m.lens}><b>{m.lens}：</b>{m.what}</li>)}</ul>
      <div className="labor-lesson"><b>警示：</b>{data.lesson}</div>
    </div>
  );
}

/** The red 「反面教材」 card on a map: the stored simulation, the failure from generation, or a button that makes one. */
export function LaborMindsetSection({ mapId, data, generating, onRefresh }: { mapId: string; data?: Stored | null; generating?: boolean; onRefresh: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { await api(`/maps/${mapId}/labor-mindset`, { body: {} }); onRefresh(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const result = isResult(data) ? data : null;
  return (
    <section className="labor-card" aria-label="反面教材：力工思维推演">
      <div className="labor-head">
        <h3><AlertTriangle size={16} />反面教材：按「力工思维」会怎么选</h3>
        <button className="btn btn-sm labor-btn" onClick={run} disabled={busy || (generating && !data)}>{busy ? <Spinner /> : null}{busy ? '推演中，约一分钟' : result ? '重新推演' : '推演一下'}</button>
      </div>
      <div className="labor-content">
      <p className="tiny labor-note">「力工思维」是网络说法，指一种做决定的方式，不是职业。这里批判的是思维方式：只靠吃苦、路径依赖、只看眼前收入、不积累资产和杠杆。任何职业的人都可能这样想，也都可以不这样想。</p>
      {result ? <><LaborMindsetView data={result} /><p className="tiny labor-note" style={{ marginTop: 8 }}>{result.at.slice(0, 10)} 生成。推演是预测，不是事实。</p></>
        : data && 'status' in data ? <p className="small labor-error">这次没有生成推演：{data.error}</p>
          : <p className="small" style={{ margin: 0 }}>{generating ? '地图生成完以后会出现在这里。' : '看一个按力工思维做决定的人，在这件事上会怎么选、几年后怎样，以及错在哪里。'}</p>}
      </div>
    </section>
  );
}
