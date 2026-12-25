'use client';
import { Sprout, TrendingUp } from 'lucide-react';
import { useApi } from '@/lib/api';

interface ValueSummary { days: number; total: number; counts: { compound: number; maintain: number; consume: number; unclassified: number }; warning: string | null }
interface Growth { mastered: number; maps: number; rules: number; analyses: number; judgments: { total: number; settled: number; hitRate: number | null; brier: number | null }; bestStreak: { days: number; habit: string | null } | null }

/** Where the last 7 days of finished to-dos went: 复利 / 维护 / 消耗 / 未分类. */
export function ValueSummaryBar() {
  const { data } = useApi<ValueSummary>('/tasks/value?days=7');
  if (!data?.total) return null;
  const parts = [
    { key: 'compound', label: '复利', color: 'var(--green, #2e9d5b)' },
    { key: 'maintain', label: '维护', color: 'var(--blue, #4a7cff)' },
    { key: 'consume', label: '消耗', color: 'var(--red, #d64545)' },
    { key: 'unclassified', label: '未分类', color: 'var(--text-3, #999)' },
  ] as const;
  return (
    <div className="card card-pad value-summary">
      <div className="row between wrap gap-8"><span className="small strong"><Sprout size={14} /> 最近 {data.days} 天完成的 {data.total} 件事</span><span className="tiny faint">在待办的「更多」里可以改分类</span></div>
      <div className="value-bar" aria-hidden>{parts.map((p) => data.counts[p.key] ? <span key={p.key} style={{ flex: data.counts[p.key], background: p.color }} /> : null)}</div>
      <div className="row gap-12 wrap tiny">{parts.map((p) => <span key={p.key}><span className="value-dot" style={{ background: p.color }} />{p.label} {data.counts[p.key]}</span>)}</div>
      {data.warning && <p className="small" style={{ marginTop: 6, color: 'var(--amber, #c58a00)' }}>{data.warning}</p>}
    </div>
  );
}

/** 我在积累什么: what time has built up, from records only. */
export function GrowthCard() {
  const { data } = useApi<Growth>('/growth');
  if (!data) return null;
  const items = [
    { n: data.mastered, label: '掌握的知识点' },
    { n: data.rules, label: '复盘总结的规则' },
    { n: data.analyses, label: '第一性原理分析' },
    ...(data.judgments.settled ? [{ n: `${Math.round((data.judgments.hitRate ?? 0) * 100)}%`, label: `判断命中率（${data.judgments.settled} 条有结论）` }] : []),
    ...(data.bestStreak ? [{ n: `${data.bestStreak.days} 天`, label: `最长习惯：${data.bestStreak.habit ?? ''}` }] : []),
  ];
  if (!items.some((i) => i.n)) return null;
  return (
    <section className="card">
      <div className="card-header"><h3><TrendingUp />我在积累什么</h3></div>
      <div className="card-body growth-grid">{items.map((i) => <div key={i.label}><div className="v">{i.n}</div><div className="tiny faint">{i.label}</div></div>)}</div>
    </section>
  );
}
