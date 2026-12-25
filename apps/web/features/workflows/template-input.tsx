'use client';
import { Plus } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Menu } from '@/components/ui/menu';
import type { DataGroup } from './data-sources';
import { WfIcon } from './icons';

const TOKEN = /(\{\{[^}]+\}\})/g;

function serialize(root: HTMLElement): string {
  let out = '';
  const walk = (node: Node, first: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) { out += node.textContent ?? ''; return; }
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.token) { out += node.dataset.token; return; }
    if (node.tagName === 'BR') { out += '\n'; return; }
    // Chrome wraps new lines in <div> when typing Enter in some cases.
    if (node.tagName === 'DIV' && node !== root && !first) out += '\n';
    node.childNodes.forEach((c, i) => walk(c, i === 0));
  };
  root.childNodes.forEach((c, i) => walk(c, i === 0));
  return out.replace(/​/g, '');
}

/**
 * Text field where references to earlier steps appear as readable pills
 * (「今日待办 · 文本」) instead of raw `{{tasks.text}}` syntax.
 */
export function TemplateInput({ value, onChange, groups, labelOf, multiline, placeholder }: {
  value: string; onChange: (v: string) => void; groups: DataGroup[]; labelOf: (token: string) => { label: string; missing: boolean };
  multiline?: boolean; placeholder?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  const range = useRef<Range | null>(null);
  const composing = useRef(false);

  const build = (text: string) => {
    const root = el.current;
    if (!root) return;
    root.innerHTML = '';
    for (const part of text.split(TOKEN)) {
      if (!part) continue;
      if (TOKEN.test(part)) {
        TOKEN.lastIndex = 0;
        root.appendChild(pill(part));
      } else root.appendChild(document.createTextNode(part));
    }
  };
  const pill = (token: string) => {
    const span = document.createElement('span');
    const { label, missing } = labelOf(token);
    span.className = `pill${missing ? ' missing' : ''}`;
    span.contentEditable = 'false';
    span.dataset.token = token;
    span.textContent = label;
    span.title = missing ? '引用的内容已不存在，请重新选择' : label;
    return span;
  };

  useLayoutEffect(() => {
    if (value !== last.current) { build(value ?? ''); last.current = value ?? ''; }
  });
  // Labels change when steps are renamed; rebuild pills without touching text.
  useEffect(() => {
    el.current?.querySelectorAll<HTMLElement>('[data-token]').forEach((p) => { const { label, missing } = labelOf(p.dataset.token!); p.textContent = label; p.classList.toggle('missing', missing); });
  });

  const emit = () => {
    if (composing.current || !el.current) return;
    const v = serialize(el.current);
    last.current = v;
    onChange(v);
  };
  const remember = () => {
    const sel = window.getSelection();
    if (sel?.rangeCount && el.current?.contains(sel.anchorNode)) range.current = sel.getRangeAt(0).cloneRange();
  };
  const insert = (token: string) => {
    const root = el.current!;
    root.focus();
    const sel = window.getSelection()!;
    let r = range.current && root.contains(range.current.startContainer) ? range.current : null;
    if (!r) { r = document.createRange(); r.selectNodeContents(root); r.collapse(false); }
    sel.removeAllRanges(); sel.addRange(r);
    r.deleteContents();
    const node = pill(token);
    r.insertNode(node);
    const after = document.createTextNode('​');
    node.after(after);
    r.setStartAfter(after); r.collapse(true);
    sel.removeAllRanges(); sel.addRange(r);
    remember();
    emit();
  };

  return (
    <div className={`tpl-input${multiline ? ' multiline' : ''}`}>
      <div ref={el} className="tpl-editable" contentEditable suppressContentEditableWarning role="textbox" aria-multiline={multiline} data-placeholder={placeholder}
        onInput={emit} onKeyUp={remember} onMouseUp={remember} onBlur={remember}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; emit(); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (multiline) document.execCommand('insertText', false, '\n');
          }
        }}
        onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} />
      {groups.length > 0 && (
        <Menu align="end" trigger={(p) => <button type="button" className="tpl-insert" {...p} onMouseDown={(e) => e.preventDefault()} title="插入上面步骤的结果"><Plus size={13} />插入数据</button>}
          items={groups.flatMap((g) => [{ heading: g.title }, ...g.options.map((o) => ({ label: o.label, icon: <WfIcon name={o.kind === 'list' ? 'list' : o.kind === 'number' ? 'hash' : g.icon} />, onSelect: () => insert(o.token) }))])} />
      )}
    </div>
  );
}
