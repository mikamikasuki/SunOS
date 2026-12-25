'use client';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import type { LawCheck } from '@/lib/types';

/**
 * 六律检查: what the independent review found when it held a conclusion against the six rules. Only flagged rules are
 * listed; `passed` shows one quiet line when a review ran and found nothing.
 */
export function LawChecks({ checks, passed = false }: { checks?: LawCheck[]; passed?: boolean }) {
  const flagged = (checks ?? []).filter((c) => c.status === 'warn' || c.status === 'violated');
  if (!flagged.length) return passed ? <div className="tiny faint row gap-6 law-pass"><ShieldCheck size={12} />六条底线检查通过</div> : null;
  return (
    <section className="law-checks" aria-label="六律检查">
      <div className="small strong row gap-6"><ShieldAlert size={14} />六律检查：{flagged.length} 处需要注意</div>
      <ul>
        {flagged.map((c) => (
          <li key={c.law} className={`law-${c.status}`}>
            <div className="row gap-6 wrap"><span className={`badge ${c.status === 'violated' ? 'badge-red' : 'badge-amber'}`}>{c.status === 'violated' ? '没守住' : '不够'}</span><b className="small">{c.name}</b></div>
            {c.finding && <div className="small" style={{ marginTop: 4 }}>{c.finding}</div>}
            {c.fix && <div className="small muted" style={{ marginTop: 2 }}>该补上：{c.fix}</div>}
            {c.evidence && <div className="tiny faint" style={{ marginTop: 2 }}>依据原文：「{c.evidence}」</div>}
          </li>
        ))}
      </ul>
    </section>
  );
}
