'use client';
import { ClaimStatusBadge, OptimismBadge, StakeBadge } from '@/components/evidence';
import { ExternalLink, MessagesSquare, RefreshCw, Scale, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Empty, Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { MapDetail, RealityReport } from '@/lib/types';

const verdictTone: Record<string, string> = { 成立: 'badge-green', 不成立: 'badge-red', 部分成立: 'badge-amber', 证据不足: '' };
const marketTone: Record<string, string> = { 更容易: 'badge-green', 差不多: '', 更难: 'badge-red', 数据不足: 'badge-outline' };
const stanceTone: Record<string, string> = { 支持: 'badge-green', 反对: 'badge-red', 复杂: 'badge-amber' };

function Source({ platform, url, date }: { platform: string; url?: string; date?: string }) {
  // The link carries the address; a URL repeated in the label (「arXiv 综述（https://…）」) only widens the column.
  const name = platform.replace(/[（(]\s*https?:\/\/[^)）]*[)）]/g, '').replace(/https?:\/\/\S+/g, '').trim() || platform;
  const label = `${name}${date ? ` · ${date}` : ''}`;
  return url && /^https?:\/\//.test(url)
    ? <a className="tiny faint row gap-2" href={url} target="_blank" rel="noreferrer noopener">{label}<ExternalLink size={11} /></a>
    : <span className="tiny faint">{label}</span>;
}

/** Re-run the field research; life maps also rewrite their 全景 page with the new findings. */

export function RealityButton({ detail, onStarted, label = '重新调研' }: { detail: MapDetail; onStarted: () => void; label?: string }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { await api(`/maps/${detail.map.id}/reality`, { body: {} }); onStarted(); } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  return <button className="btn btn-sm" onClick={run} disabled={busy || detail.map.meta.generation?.status === 'running'}>{busy ? <Spinner /> : <RefreshCw size={14} />}{label}</button>;
}

/** What people in this situation actually report, and which common beliefs survive it. */
export function RealityPanel({ detail, onRefresh }: { detail: MapDetail; onRefresh: () => void }) {
  const r = detail.map.meta.reality as RealityReport | undefined;
  if (!r?.beliefs) {
    return (
      <Empty title="还没有真实反馈" action={<RealityButton detail={detail} onStarted={onRefresh} label="开始调研" />}>
        调研会把问题的关键词发给搜索引擎和 Hacker News，阅读知乎、小红书、脉脉、一亩三分地、Reddit、Blind 等平台上亲历者的帖子，再用招聘、录取和薪资数据检验常见说法。需要能联网的模型，通常要 2-4 分钟。
      </Empty>
    );
  }
  return (
    <div className="reality col gap-16">
      {!!r.missingOptions?.length && <div className="risk-box"><TriangleAlert size={14} /><div className="small"><b>方向供需比较尚未完成：</b>缺少 {r.missingOptions.join('、')} 的比较。以下已展示的证据仍可参考。</div></div>}
      <div className="row between wrap gap-8">
        <p className="small muted grow" style={{ flexBasis: 280 }}>{r.asOf} 调研，查到 {r.searched.platforms.join('、') || '联网搜索结果'}{r.searched.hnComments ? `，其中 Hacker News 评论 ${r.searched.hnComments} 条` : ''}。社交平台的内容已经概括改写，不含用户名，点平台名可以看原帖。</p>
        <RealityButton detail={detail} onStarted={onRefresh} />
      </div>
      <section className="card card-pad">
        <h3 className="sec-h"><Scale size={16} />常见说法经得起检验吗</h3>
        {!!r.adjudication?.claims?.length && <p className="small muted">这是调研的初步结论。下面「哪些说法经得起追问」对关键说法做了更严的检验，两者不一致时以下面为准，地图内容也按下面写。</p>}
        <div className="col gap-12">
          {r.beliefs.map((b, i) => (
            <div key={i} className="belief">
              <div className="row gap-8 wrap"><span className={`badge ${verdictTone[b.verdict] ?? ''}`}>{b.verdict}</span><span className="small strong">{b.belief}</span></div>
              <p className="small" style={{ marginTop: 4 }}>{b.reality}</p>
              {b.evidence?.length > 0 && <ul className="tight evidence">{b.evidence.map((e, j) => <li key={j} className="small">{e.point} <Source {...e} /></li>)}</ul>}
            </div>
          ))}
        </div>
      </section>
      {!!r.adjudication?.claims?.length && (
        <section className="card card-pad">
          <h3 className="sec-h"><Scale size={16} />哪些说法经得起追问</h3>
          <p className="small muted">每条关键说法都追问了三件事：最初是谁测的、离真实结果多近；如果它是真的，还有什么必须成立；专门去找了反面证据。说「更容易、更赚钱」的说法要求更严。只有「可作事实」的说法会被地图当成事实使用。</p>
          {r.adjudication.summary && <p className="small" style={{ marginTop: 8 }}>{r.adjudication.summary}</p>}
          {r.adjudication.baseRate && <p className="small" style={{ marginTop: 8 }}><span className="muted">同类整体结果：</span>{r.adjudication.baseRate.referenceClass}：<b>{r.adjudication.baseRate.rate}</b><span className="muted">（{r.adjudication.baseRate.source}）</span></p>}
          {r.adjudication.worstCase && <div className="risk-box" style={{ marginTop: 8 }}><TriangleAlert size={14} /><div className="small"><b>结果较差时：</b>{r.adjudication.worstCase}</div></div>}
          {!!r.adjudication.opportunities?.length && (
            <div style={{ marginTop: 8 }}>
              <p className="small strong">有利条件</p>
              <ul className="tight">{r.adjudication.opportunities.map((o, i) => <li key={i} className="small"><span className={`badge ${o.support === '直接证明' ? 'badge-green' : 'badge-outline'}`}>{o.support === '直接证明' ? '有证据' : '推测，需核实'}</span> {o.point}<span className="muted">（{o.evidence}；{o.condition}）</span></li>)}</ul>
            </div>
          )}
          <div className="col gap-12" style={{ marginTop: 8 }}>
            {r.adjudication.claims.map((c, i) => (
              <div key={i} className="belief">
                <div className="row gap-8 wrap"><ClaimStatusBadge status={c.status} />{c.tilt !== 'pessimistic' && c.tilt !== 'neutral' && <OptimismBadge failed={c.status !== 'confirmed'} />}{c.stake && <StakeBadge />}<span className="small strong">{c.claim}</span></div>
                {c.finding && <p className="small" style={{ marginTop: 4 }}><span className="muted">检验后：</span>{c.finding}</p>}
                <p className="small"><span className="muted">出处：</span>{c.producer}{c.measuredAt && c.measuredAt !== '不明' ? `，测于 ${c.measuredAt}` : ''}（{c.proximity}）</p>
                <p className="small"><span className="muted">如果它成立：</span>{c.consequences}；{c.consequenceCheck}</p>
                {c.counterEvidence && c.counterEvidence !== '未找到' && <p className="small"><span className="muted">反面证据：</span>{c.counterEvidence}</p>}
              </div>
            ))}
          </div>
        </section>
      )}
      {(() => {
        const review = (detail.map.meta as { realityReview?: { revisions?: { nodeId: string; title: string; assumption: string; verdict: string; evidence: string; meaning: string }[] } }).realityReview;
        if (!review?.revisions?.length) return null;
        return (
          <section className="card card-pad">
            <h3 className="sec-h"><Scale size={16} />按调研修正了地图里的这些前提</h3>
            <p className="small muted">地图先按常识写成，再逐条用上面的调研核对；被推翻或只部分成立的前提，相关节点已经按证据改写，原文保存在节点里。</p>
            <div className="col gap-12" style={{ marginTop: 8 }}>
              {review.revisions.map((v) => (
                <div key={v.nodeId} className="belief">
                  <div className="row gap-8 wrap"><span className={`badge ${verdictTone[v.verdict] ?? ''}`}>{v.verdict}</span><span className="small strong">{v.title}</span></div>
                  <p className="small" style={{ marginTop: 4 }}><span className="muted">原来的前提：</span>{v.assumption}</p>
                  <p className="small"><span className="muted">证据：</span>{v.evidence}</p>
                  <p className="small"><span className="muted">意味着什么：</span>{v.meaning}</p>
                </div>
              ))}
            </div>
          </section>
        );
      })()}
      {r.markets && r.markets.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h">各方向的真实供需</h3>
          {/* Fixed column widths: one long source used to take most of the width and squeeze the text columns. */}
          <div className="table-wrap"><table className="table wrap-table market-table">
            <colgroup><col style={{ width: '18%' }} /><col style={{ width: '9%' }} /><col style={{ width: '22%' }} /><col style={{ width: '22%' }} /><col style={{ width: '17%' }} /><col style={{ width: '12%' }} /></colgroup>
            <thead><tr><th>方向</th><th>比基准</th><th>需求</th><th>竞争</th><th>趋势</th><th>来源</th></tr></thead>
            <tbody>{r.markets.map((m, i) => <tr key={i}><td className="strong">{m.option}</td><td><span className={`badge ${marketTone[m.verdict] ?? ''}`}>{m.verdict}</span></td><td>{m.demand}</td><td>{m.competition}</td><td>{m.trend}</td><td><Source platform={m.source} url={m.url} date={m.date} /></td></tr>)}</tbody>
          </table></div>
        </section>
      )}
      {r.firstPrinciples && <section className="card card-pad"><h3 className="sec-h">从基本面推一遍</h3><Markdown>{r.firstPrinciples}</Markdown></section>}
      {r.signals?.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h">硬数据</h3>
          <div className="table-wrap"><table className="table wrap-table">
            <colgroup><col style={{ width: '40%' }} /><col style={{ width: '35%' }} /><col style={{ width: '25%' }} /></colgroup>
            <thead><tr><th>指标</th><th>数值</th><th>来源</th></tr></thead>
            <tbody>{r.signals.map((s, i) => <tr key={i}><td>{s.metric}</td><td className="strong">{s.value}</td><td><Source platform={s.source} url={s.url} date={s.date} /></td></tr>)}</tbody>
          </table></div>
        </section>
      )}
      {r.voices?.length > 0 && (
        <section className="card card-pad">
          <h3 className="sec-h"><MessagesSquare size={16} />亲历者怎么说</h3>
          <div className="col gap-10">{r.voices.map((v, i) => <div key={i} className="voice"><span className={`badge ${stanceTone[v.stance] ?? ''}`}>{v.stance}</span><span className="small grow">{v.gist}</span><Source {...v} /></div>)}</div>
        </section>
      )}
      {r.implications?.length > 0 && <section className="card card-pad"><h3 className="sec-h">对你意味着什么</h3><ol className="tight">{r.implications.map((x, i) => <li key={i} className="small">{x}</li>)}</ol></section>}
      {r.caveats?.length > 0 && <div className="risk-box"><TriangleAlert size={14} /><div className="small"><b>样本偏差：</b>{r.caveats.join('；')}</div></div>}
    </div>
  );
}
