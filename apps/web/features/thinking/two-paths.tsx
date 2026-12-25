'use client';
import { GitFork } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';

export interface PathSide { choice: string; why: string; outcome: string; horizon: string; pros: string[]; cons: string[]; evidence: number[]; secondOrder?: string }
export interface PathTest { signal: string; by: string; ifConventional: string; ifSunxue: string; days?: number | null }
export interface TwoPaths {
  question: string; at: string;
  conventional: PathSide & { laws?: { law: string; name: string; why: string }[] };
  sunxue: PathSide & { principles: string[]; applied?: { principle: string; judgment: string }[] };
  same: boolean; difference: string; conventionalWins: string; firstStep: string; test?: PathTest | null; evidenceList?: string[];
}

function Side({ title, tone, side, tags, evidenceList, children }: { title: string; tone: string; side: PathSide; tags?: string[]; evidenceList?: string[]; children?: React.ReactNode }) {
  return (
    <div className="two-path">
      <div className="row gap-6 wrap"><span className={`badge ${tone}`}>{title}</span>{tags?.map((t) => <span key={t} className="badge badge-outline">{t}</span>)}</div>
      <div className="strong" style={{ marginTop: 6, lineHeight: 1.5 }}>{side.choice}</div>
      {side.why && <div className="small muted" style={{ marginTop: 4 }}>{side.why}</div>}
      <div className="small" style={{ marginTop: 8 }}><b>推演（{side.horizon}）：</b>{side.outcome}</div>
      {/* A projection is not a fact: say what it rests on, or that it is an inference. */}
      <div className="tiny faint" style={{ marginTop: 2 }}>{side.evidence.length && evidenceList?.length ? `依据：${side.evidence.map((n) => evidenceList[n - 1]).filter(Boolean).join('；')}` : '这是推断，没有直接依据'}</div>
      <div className="small" style={{ marginTop: 8 }}><b>好处</b><ul className="tight">{side.pros.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
      <div className="small" style={{ marginTop: 4 }}><b>代价</b><ul className="tight">{side.cons.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
      {side.secondOrder && <div className="small" style={{ marginTop: 4 }}><b>再往后一步：</b>{side.secondOrder}</div>}
      {children}
    </div>
  );
}

/** The comparison itself, for a map, a chat answer or a first-principles result. */
/** How reality will show which path was right, with a way to put it in 判断簿 so it is actually checked. */
function PathTestBox({ data, mapId }: { data: TwoPaths; mapId?: string }) {
  const ui = useUi();
  const [state, setState] = useState<'idle' | 'busy' | 'saved'>('idle');
  const t = data.test!;
  const save = async () => {
    setState('busy');
    try {
      await api('/beliefs', { body: {
        statement: `「${data.sunxue.choice}」是比「${data.conventional.choice}」更好的选择`.slice(0, 500),
        basis: `两条路对比的关键分歧：${data.difference}`.slice(0, 2000),
        conditions: `${t.by}看「${t.signal}」。出现下面的结果，就说明传统的那条路才是对的：${t.ifConventional}`.slice(0, 1000),
        // The check comes due when the test says to look; 30 days, the app's usual interval, when it gave no number.
        recheckOn: new Date(Date.now() - new Date().getTimezoneOffset() * 60000 + (t.days ?? 30) * 86_400_000).toISOString().slice(0, 10),
        confidence: '中', source: mapId ? 'map' : 'chat', ...(mapId ? { mapId } : {}),
      } });
      await invalidate('/beliefs', '/dashboard');
      setState('saved');
      ui.toast('已记进判断簿，到期用现实结果检验', 'success');
    } catch (e) { setState('idle'); ui.error(e); }
  };
  return (
    <div className="small two-path-test">
      <b>怎么知道哪条路对：</b>{t.by}看「{t.signal}」。
      <ul className="tight"><li><b>说明传统路径是对的：</b>{t.ifConventional}</li><li><b>说明孙学路径是对的：</b>{t.ifSunxue}</li></ul>
      <button className="btn btn-sm" disabled={state !== 'idle'} onClick={save}>{state === 'busy' ? <Spinner /> : null}{state === 'saved' ? '已记进判断簿' : '把这个检验记进判断簿'}</button>
    </div>
  );
}

export function TwoPathsView({ data, mapId }: { data: TwoPaths; mapId?: string }) {
  return (
    <div>
      {data.same && <p className="small" style={{ marginBottom: 8 }}>这一次，按孙学推出来的选择和多数人的选择是同一个：不是每件事都要走少有人走的路。</p>}
      <div className="two-paths">
        <Side title="传统路径" tone="badge-amber" side={data.conventional} evidenceList={data.evidenceList}>
          {/* Which of the six 「绝不」 rules this path runs into here; an empty list is a valid answer and shows nothing. */}
          {data.conventional.laws?.length ? <div className="small" style={{ marginTop: 6 }}><b>会踩到的底线</b><ul className="tight">{data.conventional.laws.map((l) => <li key={l.law}><span className="badge badge-red">{l.name}</span> {l.why}</li>)}</ul></div> : null}
        </Side>
        <Side title="孙学路径" tone="badge-accent" side={data.sunxue} tags={data.sunxue.applied?.length ? undefined : data.sunxue.principles} evidenceList={data.evidenceList}>
          {/* Each principle with the judgment it gives on this decision, not its definition. */}
          {data.sunxue.applied?.length ? <div className="small" style={{ marginTop: 6 }}><b>原则怎么用在这件事上</b><ul className="tight">{data.sunxue.applied.map((a) => <li key={a.principle}><span className="badge badge-outline">{a.principle}</span> {a.judgment}</li>)}</ul></div> : null}
        </Side>
      </div>
      <div className="small" style={{ marginTop: 10 }}><b>关键分歧：</b>{data.difference}</div>
      <div className="small" style={{ marginTop: 4 }}><b>什么时候传统路径更好：</b>{data.conventionalWins}</div>
      {data.firstStep && <div className="small" style={{ marginTop: 4 }}><b>本周的最小一步：</b>{data.firstStep}</div>}
      {data.test && <PathTestBox data={data} mapId={mapId} />}
    </div>
  );
}

/** 「两条路」 on a map: the stored comparison, or a button that makes one. */
export function TwoPathsSection({ mapId, data, onRefresh }: { mapId: string; data?: TwoPaths | null; onRefresh: () => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { await api(`/maps/${mapId}/two-paths`, { body: {} }); onRefresh(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return (
    <section className="card card-pad">
      <div className="row between gap-8 wrap">
        <h3 className="sec-h" style={{ margin: 0 }}><GitFork size={16} />两条路：传统的选择和孙学的选择</h3>
        <button className="btn btn-sm" onClick={run} disabled={busy}>{busy ? <Spinner /> : null}{busy ? '对比中，约一分钟' : data ? '重新对比' : '对比一下'}</button>
      </div>
      {data ? <div style={{ marginTop: 10 }}><TwoPathsView data={data} mapId={mapId} /><p className="tiny faint" style={{ marginTop: 8 }}>{data.at.slice(0, 10)} 生成。两边的结果都是推演，不是事实；用最小一步去验证。</p></div>
        : <p className="small muted" style={{ marginTop: 8 }}>多数人在这件事上会怎么选、会走到哪里；按你的八条原则会怎么选、会走到哪里。两边都写好处和代价，也写清什么情况下常规选择反而更好。</p>}
    </section>
  );
}
