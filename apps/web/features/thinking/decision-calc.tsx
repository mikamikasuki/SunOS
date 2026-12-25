'use client';
import { BookmarkPlus, Calculator, Check } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useUi } from '@/components/ui/toast';
import { api, invalidate } from '@/lib/api';
import { addDays, localDate } from '@/lib/format';
import type { DecisionCalc } from '@/lib/types';
import { PremortemList, premortemConditions } from './premortem';

const pct = (p: number) => `${Math.round(p * 1000) / 10}%`;
const num = (x: number) => (Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('zh-CN');

/**
 * 决策计算: the numbers behind a decision answer, computed by code. Every probability shows its path from the reference
 * class through each piece of evidence, so the person can redo it and see which input the conclusion hangs on.
 */
export function DecisionCalcCard({ calc, question }: { calc: DecisionCalc; question?: string }) {
  const subjective = calc.unit === '分';
  return (
    <details className="calc-card">
      <summary className="small"><Calculator size={14} />决策计算：{calc.best ? <>按账算「<b>{calc.best}</b>」更好</> : '没有可选的方案'}{calc.flip ? <span className="muted">，成功率低于 {pct(calc.flip.threshold)} 时改选「{calc.runnerUp}」</span> : null}</summary>
      <div className="calc-body">
        <div className="table-wrap calc-table-wrap"><table className="wrap-table calc-table">
          <thead><tr><th>方案</th><th>成功率</th><th>期望值</th><th>失败时</th><th>最大损失</th><th>能反悔</th><th>见信号</th></tr></thead>
          <tbody>{calc.options.map((o) => (
            <tr key={o.name} className={o.name === calc.best ? 'calc-best' : o.dominatedBy ? 'calc-dominated' : ''}>
              <td><b>{o.name}</b>{o.dominatedBy ? <div className="tiny faint">全面不如「{o.dominatedBy}」</div> : null}</td>
              <td>{pct(o.probability)}{!o.anchored && <div className="tiny faint">估计</div>}</td>
              <td>{num(o.ev)}{calc.unit}</td>
              <td>{num(o.ifFails)}{calc.unit}</td>
              <td style={o.bearable === false ? { color: 'var(--red)' } : undefined}>{num(o.maxLoss)}{calc.unit}{o.bearable === false && <div className="tiny">超过承受线</div>}</td>
              <td>{o.reversible ? '能' : '不能'}</td>
              <td>{o.signalMonths} 个月</td>
            </tr>
          ))}</tbody>
        </table></div>
        {/* Phones: the table's risk columns (失败时、最大损失) sat off-screen, so each option is a compact card instead. */}
        <div className="calc-list">{calc.options.map((o) => (
          <div key={o.name} className={`calc-item${o.name === calc.best ? ' calc-best' : o.dominatedBy ? ' calc-dominated' : ''}`}>
            <div className="small strong">{o.name}{o.name === calc.best ? <span className="badge badge-accent" style={{ marginLeft: 6 }}>按账算最好</span> : null}</div>
            {o.dominatedBy ? <div className="tiny faint">全面不如「{o.dominatedBy}」</div> : null}
            <div className="calc-kv tiny">
              <span>成功率 <b>{pct(o.probability)}</b>{!o.anchored && '（估计）'}</span>
              <span>期望值 <b>{num(o.ev)}{calc.unit}</b></span>
              <span>失败时 <b>{num(o.ifFails)}{calc.unit}</b></span>
              <span style={o.bearable === false ? { color: 'var(--red)' } : undefined}>最大损失 <b>{num(o.maxLoss)}{calc.unit}</b>{o.bearable === false ? '（超过承受线）' : ''}</span>
              <span>{o.reversible ? '能反悔' : '不能反悔'} · {o.signalMonths} 个月见信号</span>
            </div>
          </div>
        ))}</div>
        <div className="label" style={{ marginTop: 10 }}>成功率怎么来的</div>
        {calc.options.map((o) => (
          <div key={o.name} className="tiny calc-steps"><b>{o.name}</b>：{o.steps.map((s, i) => <span key={i}>{i ? ' → ' : ''}{s.label} <b>{pct(s.probability)}</b><span className="faint">（{s.source}）</span></span>)}</div>
        ))}
        {calc.warnings.length > 0 && <ul className="tight small calc-warn">{calc.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
        <PremortemList items={calc.premortem} subject={calc.best ?? undefined} />
        <SaveToLedger calc={calc} question={question} />
        <p className="tiny faint">期望值 = 成功率 × 成功收益 +（1 − 成功率）×（一般和失败的加权收益）− 从今天起的成本；已经花掉的不计入。{subjective ? '单位「分」是主观满意度，只用来比较方案。' : ''}{calc.tolerance !== null ? ` 承受线：${num(calc.tolerance)}${calc.unit}。` : ''}</p>
      </div>
    </details>
  );
}

/** The judgment this decision rests on, as a 判断簿 entry: the computed choice, its success probability, and the flip point as the condition to change course. */
export function calcBelief(calc: DecisionCalc, question?: string) {
  const best = calc.options.find((o) => o.name === calc.best);
  if (!best) return null;
  return {
    statement: `${question ? `关于「${question.slice(0, 60)}」：` : ''}选「${best.name}」，成功概率约 ${pct(best.probability)}`.slice(0, 500),
    basis: best.steps.map((s) => `${s.label}→${pct(s.probability)}（${s.source}）`).join('；').slice(0, 2000),
    confidence: (best.anchored ? (best.probability >= 0.7 ? '高' : '中') : '低') as '高' | '中' | '低',
    conditions: [premortemConditions(calc.premortem), calc.flip ? `成功率低于 ${pct(calc.flip.threshold)} 时改选「${calc.runnerUp}」` : ''].filter(Boolean).join('；').slice(0, 1000) || '按回答里的改判条件',
    recheckOn: addDays(localDate(), Math.max(14, Math.round((best.signalMonths || 3) * 30))),
    source: 'chat' as const,
    // The computed probability, so the outcome can be scored against it later (Brier, on the 判断簿 page).
    probability: Math.round(best.probability * 1000) / 1000,
  };
}

function SaveToLedger({ calc, question }: { calc: DecisionCalc; question?: string }) {
  const ui = useUi();
  const [saved, setSaved] = useState(false);
  const belief = calcBelief(calc, question);
  if (!belief) return null;
  const save = async () => {
    try { await api('/beliefs', { body: belief }); await invalidate('/beliefs', '/dashboard'); setSaved(true); ui.toast(`已存进判断簿，${belief.recheckOn} 提醒你复查`, 'success'); } catch (e) { ui.error(e); }
  };
  return saved
    ? <div className="small row gap-6" style={{ marginTop: 10 }}><Check size={14} />已存进判断簿 · <Link href="/beliefs">查看</Link></div>
    : <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={save}><BookmarkPlus size={14} />存进判断簿，到期复查</button>;
}
