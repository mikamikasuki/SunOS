'use client';
import { BookmarkCheck, BookmarkPlus } from 'lucide-react';
import { useState } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api } from '@/lib/api';
import type { ChatMessage } from '@/lib/types';

/**
 * 「记住这些？」: facts the user mentioned that later conversations should know (allergies, city, budget…). Nothing is
 * saved until the user presses 记住; each fact can be unticked or reworded first. Saved facts can be removed in 设置.
 */
export function MemoryCard({ message, onChange }: { message: ChatMessage; onChange: (m: ChatMessage) => void }) {
  const ui = useUi();
  const memory = message.memory!;
  const [items, setItems] = useState(() => memory.facts.map((text) => ({ text, keep: true, replaces: memory.replaces?.[text] })));
  const [busy, setBusy] = useState(false);
  if (memory.saved) {
    return memory.saved.length
      ? <div className="memory-card saved"><BookmarkCheck size={14} />已记住：{memory.saved.join('；')}<a className="link tiny" href="/settings#profile">管理</a></div>
      : null;
  }
  const save = async (facts: string[], replace: string[] = []) => {
    setBusy(true);
    try { onChange(await api<ChatMessage>(`/chat/messages/${message.id}/memory`, { body: { facts, replace } })); if (facts.length) ui.toast('已记住，之后的对话会用到', 'success'); }
    catch (e) { ui.error(e); } finally { setBusy(false); }
  };
  const kept = items.filter((i) => i.keep && i.text.trim()).map((i) => i.text.trim());
  return (
    <div className="memory-card">
      <div className="ask-head"><BookmarkPlus size={14} />记住这些？之后的对话和规划会用到</div>
      {items.map((item, n) => (
        <div key={n} className="memory-row">
          <label className="memory-item">
            <input type="checkbox" checked={item.keep} onChange={(e) => setItems((list) => list.map((x, i) => (i === n ? { ...x, keep: e.target.checked } : x)))} />
            <input className="input" aria-label={`要记住的第 ${n + 1} 条`} value={item.text} maxLength={80} onChange={(e) => setItems((list) => list.map((x, i) => (i === n ? { ...x, text: e.target.value } : x)))} />
          </label>
          {item.replaces && <div className="tiny faint memory-replaces">会替换之前记住的「{item.replaces.text}」</div>}
        </div>
      ))}
      <div className="row end gap-6">
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => save([])}>不用记</button>
        <button className="btn btn-sm" disabled={busy || !kept.length} onClick={() => save(kept, items.filter((i) => i.keep && i.text.trim() && i.replaces).map((i) => i.replaces!.id))}>{busy ? <Spinner /> : null}记住{kept.length ? `（${kept.length}）` : ''}</button>
      </div>
    </div>
  );
}
