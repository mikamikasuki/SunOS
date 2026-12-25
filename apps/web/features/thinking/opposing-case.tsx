'use client';
import { Scale } from 'lucide-react';
import type { OpposingCase } from '@/lib/types';

/** 反方的论点: for a major decision, the strongest case for the runner-up, which the answer above had to respond to. */
export function OpposingCaseCard({ c }: { c: OpposingCase }) {
  return (
    <details className="calc-card">
      <summary className="small"><Scale size={14} />重大决定，反方为「{c.option}」辩护的 {c.points.length} 条论点{c.responded ? '（回答已逐条回应）' : '（回答没有正面回应，请自己掂量）'}</summary>
      <ol className="tight small" style={{ marginTop: 8 }}>
        {c.points.map((p, i) => <li key={i}>{p.point}<div className="tiny faint">依据：{p.basis}</div></li>)}
      </ol>
    </details>
  );
}
