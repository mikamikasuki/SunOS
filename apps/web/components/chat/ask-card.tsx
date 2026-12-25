'use client';
import { Check, MessageCircleQuestion } from 'lucide-react';
import { useState } from 'react';
import type { Ask, AskQuestion } from '@/lib/types';

/** The message an answered card sends: one line the model reads, the raw values kept for the card. */
export function answerText(ask: Ask, values: Record<string, string>) {
  return `【补充信息】${ask.questions.filter((q) => values[q.id]?.trim()).map((q) => `${q.label.replace(/[？?]$/, '')}=${values[q.id].trim()}${q.kind === 'number' && q.unit ? ` ${q.unit}` : ''}`).join('；')}`;
}

function Field({ q, value, onChange }: { q: AskQuestion; value: string; onChange: (v: string) => void }) {
  if (q.kind === 'choice' || q.kind === 'multi') {
    const picked = q.kind === 'multi' ? value.split('、').filter(Boolean) : [value];
    const toggle = (o: string) => {
      if (q.kind === 'choice') return onChange(value === o ? '' : o);
      onChange((picked.includes(o) ? picked.filter((x) => x !== o) : [...picked, o]).join('、'));
    };
    return (
      <div className="ask-options" role={q.kind === 'choice' ? 'radiogroup' : 'group'} aria-label={q.label}>
        {q.options!.map((o) => (
          <button key={o} type="button" className={`ask-option${picked.includes(o) ? ' on' : ''}`} role={q.kind === 'choice' ? 'radio' : 'checkbox'} aria-checked={picked.includes(o)} onClick={() => toggle(o)}>{o}</button>
        ))}
      </div>
    );
  }
  return (
    <span className="row gap-6">
      <input className="input" aria-label={q.label} type={q.kind === 'number' ? 'number' : q.kind === 'date' ? 'date' : 'text'} inputMode={q.kind === 'number' ? 'decimal' : undefined}
        placeholder={q.placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
      {q.kind === 'number' && q.unit && <span className="tiny faint">{q.unit}</span>}
    </span>
  );
}

/**
 * Questions the assistant needs answered to give a specific recommendation. Answering sends one message with all
 * values; skipping asks for the general answer. An answered card shows what was said.
 */
export function AskCard({ ask, busy, onAnswer }: { ask: Ask; busy: boolean; onAnswer: (text: string, values: Record<string, string>) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  if (ask.answers) {
    return (
      <div className="ask-card answered">
        <div className="ask-head"><Check size={14} />{Object.keys(ask.answers).length ? '已补充' : '已跳过，按常见情况回答'}</div>
        <ul className="ask-summary">{ask.questions.filter((q) => ask.answers![q.id]).map((q) => <li key={q.id}><span className="faint">{q.label}</span> {ask.answers![q.id]}</li>)}</ul>
      </div>
    );
  }
  const filled = ask.questions.filter((q) => values[q.id]?.trim()).length;
  return (
    <form className="ask-card" onSubmit={(e) => { e.preventDefault(); if (filled) onAnswer(answerText(ask, values), values); }}>
      <div className="ask-head"><MessageCircleQuestion size={14} />{ask.why || '补充这些，建议会更贴合你'}</div>
      {ask.questions.map((q) => (
        <div key={q.id} className="ask-question">
          <div className="small">{q.label}</div>
          <Field q={q} value={values[q.id] ?? ''} onChange={(v) => setValues((cur) => ({ ...cur, [q.id]: v }))} />
        </div>
      ))}
      <div className="row end gap-6">
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onAnswer('先按常见情况回答就行，这些我暂时不补充。', {})}>跳过，按常见情况</button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !filled}>告诉助手{filled ? `（${filled}/${ask.questions.length}）` : ''}</button>
      </div>
    </form>
  );
}
