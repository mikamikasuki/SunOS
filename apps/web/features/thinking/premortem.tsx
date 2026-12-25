'use client';
import { Skull } from 'lucide-react';
import type { Premortem } from '@/lib/types';

/** 事前验证: assume it failed a year from now; each cause with its early signal and the stop line derived from it. */
export function PremortemList({ items, subject }: { items?: Premortem[]; subject?: string }) {
  if (!items?.length) return null;
  return (
    <div className="premortem">
      <div className="label row gap-6"><Skull size={13} />事前验证：假设{subject ? `「${subject}」` : '这样做'}一年后失败了</div>
      <ol className="tight small">{items.map((p, i) => (
        <li key={i}><b>{p.cause}</b><div className="tiny muted">早期信号：{p.signal}</div><div className="tiny">止损线：{p.stopLine || '—'}{!p.measurable && <span className="faint">（没有可量化的数字，到时要自己判断）</span>}</div></li>
      ))}</ol>
    </div>
  );
}

/** The measurable stop lines as one condition text. */
export const premortemConditions = (items?: Premortem[]) => (items ?? []).filter((p) => p.measurable).map((p) => p.stopLine).join('；');
