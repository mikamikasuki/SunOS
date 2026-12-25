'use client';
import { SearchCheck } from 'lucide-react';
import type { VerifiedClaim } from '@/lib/types';

/**
 * 逐条核对: the answer's factual claims judged one by one against the evidence. Only sent when something was not
 * supported; supported claims are counted, the rest are listed.
 */
export function VerifiedClaims({ claims }: { claims?: VerifiedClaim[] }) {
  const open = (claims ?? []).filter((c) => c.verdict !== 'supported');
  if (!open.length) return null;
  const supported = (claims ?? []).length - open.length;
  return (
    <details className="calc-card">
      <summary className="small"><SearchCheck size={14} />逐条核对：{supported} 条说法有证据，{open.length} 条{open.some((c) => c.verdict === 'contradicted') ? '有问题' : '证据里找不到'}</summary>
      <ul className="tight small" style={{ marginTop: 8 }}>
        {open.map((c, i) => (
          <li key={i}><span className={`badge ${c.verdict === 'contradicted' ? 'badge-red' : 'badge-amber'}`}>{c.verdict === 'contradicted' ? '与证据矛盾' : '没有证据'}</span> {c.claim}{c.note ? <div className="tiny muted">证据 [{c.evidence}] 实际是：{c.note}</div> : null}</li>
        ))}
      </ul>
      <p className="tiny faint">核对时只看这次的现实核查，不看回答本身；「有证据」还要求证据里出现同一个数字。没有证据的说法不一定错，用之前请自己核实。</p>
    </details>
  );
}
