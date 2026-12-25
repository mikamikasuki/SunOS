'use client';
import { AlertTriangle, CheckCircle2, ExternalLink, Play, RotateCcw, Square, Users } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Markdown, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, useApi } from '@/lib/api';
import type { MapDetail, ModelRef, RunDetail } from '@/lib/types';

const stepLabel: Record<string, string> = { trigger: '开始', asset: '取数并计算', cmp: '同口径取数', pf: '持仓数据', strat: '构建策略', tech: '技术面', fund: '基本面', val: '估值', opt: '期权', macro: '宏观与事件', risk: '风险', sun: '孙学视角', bull: '看多论证', bear: '看空论证', review: '风险审查', report: '综合结论', compare: '标的比较', earn: '财报前瞻', explain: '策略解读', health: '组合体检', stress: '压力分析', pm: '事前验证' };
const key = (mapId: string) => `sunos.invest.run.${mapId}`;

export function AnalysisPanel({ detail, onDone, sharesPerUnit, shareRatios }: { detail: MapDetail; onDone: () => void; sharesPerUnit?: number; shareRatios?: Record<string, number> }) {
  const ui = useUi();
  const map = detail.map;
  const inv = map.meta.invest ?? {};
  const [runId, setRunId] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [peers, setPeers] = useState((inv.peers ?? []).join(','));
  const [sunxue, setSunxue] = useState(false);
  const [model, setModel] = useState<ModelRef | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { try { setRunId(localStorage.getItem(key(map.id))); } catch { /* storage unavailable */ } }, [map.id]);
  const { data: run } = useApi<RunDetail>(runId ? `/runs/${runId}` : null, { refreshInterval: (d) => (d && ['running', 'queued'].includes(d.status) ? 2000 : 0) });
  const active = run && ['running', 'queued'].includes(run.status);
  useEffect(() => { if (run?.status === 'succeeded') onDone(); }, [run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setBusy(true);
    try {
      const r = await api<{ runId: string }>(`/invest/maps/${map.id}/analysis`, { body: { question: question || undefined, peers: peers ? peers.split(/[,，\s]+/).filter(Boolean) : undefined, sunxue, model, sharesPerUnit, shareRatios } });
      setRunId(r.runId);
      try { localStorage.setItem(key(map.id), r.runId); } catch { /* storage unavailable */ }
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const resume = async () => { try { const r = await api<{ runId: string }>(`/runs/${runId}/resume`, { method: 'POST' }); setRunId(r.runId); try { localStorage.setItem(key(map.id), r.runId); } catch { /* storage unavailable */ } } catch (e) { ui.error(e); } };
  const cancel = async () => { try { await api(`/runs/${runId}/cancel`, { method: 'POST' }); } catch (e) { ui.error(e); } };

  const nodes = run?.graph.nodes ?? [];
  const steps = run?.steps ?? [];
  const stepOf = (id: string) => steps.filter((s) => s.nodeId === id).at(-1);
  const roleOutputs = steps.filter((s) => s.nodeType === 'invest_analyst' && s.status === 'succeeded' && s.output?.text);
  const report = steps.find((s) => s.nodeType === 'invest_report' && s.status === 'succeeded')?.output;
  const dataStep = steps.find((s) => ['invest_asset', 'invest_portfolio', 'invest_compare', 'invest_options'].includes(s.nodeType) && s.status === 'succeeded')?.output;
  const last = map.meta.invest?.lastAnalysis;

  return (
    <div className="isection">
      <div className="icard">
        <h3 className="row gap-6"><Users size={15} />多角色深度分析</h3>
        <p className="small muted" style={{ margin: 0 }}>
          {inv.mode === 'portfolio' ? '代码先算出组合的构成、风险、压力测试和假设分析，再由组合体检和压力分析两个角色解读，最后写成条件式结论。' : inv.mode === 'compare' ? '代码按同一口径计算每个标的的指标，比较角色并排解读，最后写出各自适合的条件。'
            : '代码先算出八个板块的全部指标，技术、基本面、估值、期权、宏观、风险六位分析员并行解读，看多和看空研究员各自论证，风险审查找出最脆弱的假设，最后写成条件式结论和证伪条件。'}
          每一步只能引用计算出的数字，自动核对来源；没通过的会重写一次，仍不通过的句子会被删掉并标出。
        </p>
        <textarea className="input" rows={2} placeholder="你最关心的问题（可空），例如：现在的估值隐含了什么增长？" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <div className="row wrap gap-10">
          {inv.mode === 'asset' && <input className="input input-sm" style={{ width: 220 }} placeholder="同行代码，逗号分隔（可空）" value={peers} onChange={(e) => setPeers(e.target.value)} />}
          {inv.mode === 'asset' && <Switch checked={sunxue} onChange={setSunxue} label="加入孙学视角分析员" />}
          <ModelChip value={model} onChange={setModel} feature="invest.analysis" />
          <div className="grow" />
          {active ? <button className="btn btn-sm" onClick={cancel}><Square />停止</button> : <button className="btn btn-primary btn-sm" disabled={busy} onClick={start}>{busy ? <Spinner /> : <Play />}开始分析</button>}
          {run && ['failed', 'cancelled'].includes(run.status) && <button className="btn btn-sm" onClick={resume}><RotateCcw />从中断处继续</button>}
        </div>
      </div>

      {run && (
        <div className="icard">
          <div className="row between wrap gap-8"><h3>进度</h3><span className="tiny faint">{run.status === 'succeeded' ? '已完成' : run.status === 'failed' ? `失败：${run.error ?? ''}` : run.status === 'cancelled' ? '已停止' : '运行中'} · {run.workflowId ? <Link href={`/workflows/${run.workflowId}`} className="faint">在流程中查看和编辑 <ExternalLink size={11} /></Link> : <span>{run.workflowName}（已删除）</span>}</span></div>
          <div className="steps-line">{nodes.map((n) => { const s = stepOf(n.id); return <span key={n.id} className="step-pill" data-status={s?.status ?? 'pending'} title={s?.error ?? ''}>{s?.status === 'running' ? <Spinner /> : s?.status === 'succeeded' ? <CheckCircle2 size={12} /> : s?.status === 'failed' ? <AlertTriangle size={12} /> : null}{stepLabel[n.id] ?? n.name}{s?.usage?.reused ? '（复用）' : ''}</span>; })}</div>
          {dataStep?.missing?.length > 0 && <details><summary className="small muted">这次分析缺少的数据（{dataStep.missing.length} 项）</summary><ul className="missing-list" style={{ margin: '6px 0 0', padding: 0 }}>{dataStep.missing.map((m: any, i: number) => <li key={i}><span><b style={{ fontWeight: 500 }}>{m.label}</b>：{m.reason}</span></li>)}</ul></details>}
          {dataStep?.privacy && <p className="tiny faint" style={{ margin: 0 }}>发送给模型的内容：{dataStep.privacy.weightsOnly ? '只有权重和比例，没有金额' : '包含金额'}{dataStep.privacy.hideTickers ? '，代码已换成代号' : ''}。</p>}
        </div>
      )}

      {report && (
        <div className="icard">
          <div className="role-head"><h3>综合结论</h3>{report.ok ? <span className="tiny check-ok">✓ 所有数字都能追溯到数据</span> : <span className="tiny check-bad">⚠ 有数字未通过来源检查，已在下方标出</span>}</div>
          <Markdown>{report.text.split('\n---\n')[0]}</Markdown>
        </div>
      )}
      {roleOutputs.map((s) => (
        <div key={s.id} className="role-card">
          <div className="role-head"><b>{s.output.label}</b>{s.output.ok ? <span className="tiny check-ok">✓ 来源检查通过</span> : <span className="tiny check-bad">⚠ 来源检查未完全通过</span>}{s.output.attempts > 1 && <span className="tiny faint">（重写过一次）</span>}</div>
          <Markdown className="prose">{s.output.text}</Markdown>
          {s.output.removed?.length > 0 && <details><summary className="tiny check-bad">删掉了 {s.output.removed.length} 句无法溯源的话</summary><ul className="tiny faint">{s.output.removed.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul></details>}
        </div>
      ))}
      {!run && last && (
        <div className="icard">
          <div className="role-head"><h3>上次分析 · {last.at.slice(0, 10)}</h3>{last.ok ? <span className="tiny check-ok">✓ 来源检查通过</span> : <span className="tiny check-bad">⚠ 部分未通过</span>}</div>
          <Markdown>{last.markdown}</Markdown>
        </div>
      )}
    </div>
  );
}
