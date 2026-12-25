'use client';
import { Check, GraduationCap, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { MapNode, ModelRef } from '@/lib/types';

interface Question { question: string; options?: string[]; answer: string; explanation: string }

const grades = [
  { grade: 1, label: '忘了', hint: '明天再来', tone: 'btn-danger' },
  { grade: 3, label: '困难', hint: '想了很久', tone: '' },
  { grade: 4, label: '良好', hint: '基本记得', tone: '' },
  { grade: 5, label: '轻松', hint: '完全掌握', tone: 'btn-soft' },
];

const norm = (s: string) => s.trim().replace(/^[A-Da-d][.、:：)\s]\s*/, '').replace(/\s+/g, '').toLowerCase();

/** Answers arrive as full option text, "B", or "B. text"; accept any of those. */
function matchesAnswer(option: string, index: number, answer: string) {
  const letter = answer.trim().match(/^([A-Da-d])(?:$|[.、:：)\s])/)?.[1];
  if (letter && letter.toUpperCase().charCodeAt(0) - 65 === index) return true;
  const a = norm(answer), o = norm(option);
  return Boolean(a && o && (a === o || (a.length > 3 && o.includes(a)) || (o.length > 3 && a.includes(o))));
}

/** Active-recall quiz followed by an SM-2 self grade, like an Anki review session. */
export function QuizDialog({ mapId, node, model, onClose, onReviewed }: { mapId: string; node: MapNode; model: ModelRef | null; onClose: () => void; onReviewed: () => void }) {
  const ui = useUi();
  const [questions, setQuestions] = useState<Question[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [draft, setDraft] = useState('');
  const [correct, setCorrect] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setQuestions(null); setError(null); setIndex(0); setCorrect(0); setPicked(null); setRevealed(false); setDraft('');
    api<{ questions: Question[] }>(`/maps/${mapId}/nodes/${node.id}/quiz`, { body: { model }, signal: controller.signal }).then((r) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(r.questions) || !r.questions.length) { setError('没有生成可用题目，请关闭后重新出题'); return; }
      setQuestions(r.questions);
    }).catch((e) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [mapId, node.id, model]);

  const q = questions?.[index];
  const finished = questions && questions.length > 0 && index >= questions.length;
  const next = () => { setIndex(index + 1); setPicked(null); setRevealed(false); setDraft(''); };
  const grade = async (value: number) => {
    if (!finished) return;
    setSaving(true);
    try { await api(`/maps/${mapId}/nodes/${node.id}/review`, { body: { grade: value } }); onReviewed(); ui.toast('已安排下一次复习', 'success'); onClose(); }
    catch (e) { ui.error(e); } finally { setSaving(false); }
  };

  return (
    <Dialog open onClose={onClose} size="wide" title={<span className="row"><GraduationCap size={18} />复习：{node.title}</span>}
      description={questions ? (finished ? '答完了，给自己的掌握程度打个分' : `第 ${index + 1} / ${questions.length} 题`) : undefined}>
      {!questions && !error && <div className="center col" style={{ padding: 40, color: 'var(--text-3)' }}><Spinner large /><span className="small">正在出题…</span></div>}
      {error && <p style={{ color: 'var(--red)' }}>{error}</p>}
      {q && !finished && (
        <div className="col gap-12">
          <div className="quiz-q">{q.question}</div>
          {q.options?.length ? (
            <div className="col gap-6">
              {q.options.map((o, oi) => {
                const isAnswer = matchesAnswer(o, oi, q.answer);
                const state = picked ? (isAnswer ? 'right' : picked === o ? 'wrong' : '') : '';
                return (
                  <button key={o} className={`quiz-option ${state}`} disabled={Boolean(picked)} onClick={() => { setPicked(o); setRevealed(true); if (isAnswer) setCorrect((c) => c + 1); }}>
                    {state === 'right' && <Check size={15} />}{state === 'wrong' && <X size={15} />}{o}
                  </button>
                );
              })}
            </div>
          ) : (
            <textarea className="textarea" rows={3} placeholder="先试着自己回答（主动回忆比重读有效得多）" value={draft} onChange={(e) => setDraft(e.target.value)} />
          )}
          {revealed ? (
            <div className="ai-result">
              <div className="strong small" style={{ marginBottom: 4 }}>答案：{q.answer}</div>
              <Markdown>{q.explanation}</Markdown>
            </div>
          ) : !q.options?.length && <button className="btn" onClick={() => setRevealed(true)}>显示答案</button>}
          {revealed && (
            <div className="row end gap-6">
              {!q.options?.length && <><button className="btn btn-sm" onClick={next}>没答对</button><button className="btn btn-sm" onClick={() => { setCorrect((c) => c + 1); next(); }}>答对了</button></>}
              {q.options?.length ? <button className="btn btn-primary btn-sm" onClick={next}>下一题</button> : null}
            </div>
          )}
        </div>
      )}
      {finished && (
        <div className="col gap-12">
          <p className="muted">答对 {correct} / {questions!.length}。根据你的感受打分，系统会用间隔重复算法（SM-2）安排下一次复习。</p>
          <div className="grade-row">
            {grades.map((g) => (
              <button key={g.grade} className={`btn btn-lg ${g.tone}`} disabled={saving} onClick={() => grade(g.grade)}>
                <span className="col gap-2" style={{ alignItems: 'center' }}><span>{g.label}</span><span className="tiny faint">{g.hint}</span></span>
              </button>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}
