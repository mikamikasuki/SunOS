'use client';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface MenuItem {
  label?: string; icon?: ReactNode; onSelect?: () => void; danger?: boolean; disabled?: boolean;
  separator?: boolean; heading?: string; hint?: ReactNode;
}

/** Dropdown anchored to its trigger; closes on outside click, Escape or selection. */
export function Menu({ trigger, items, align = 'end' }: { trigger: (props: { onClick: (e: React.MouseEvent) => void; onKeyDown: (e: React.KeyboardEvent) => void; 'aria-expanded': boolean; 'aria-haspopup': 'menu' }) => ReactNode; items: MenuItem[]; align?: 'start' | 'end' }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const openAtEnd = useRef(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!anchor || !menu.current) return;
    const rect = menu.current.getBoundingClientRect();
    let left = align === 'end' ? anchor.right - rect.width : anchor.left;
    left = Math.max(8, Math.min(left, window.innerWidth - rect.width - 8));
    let top = anchor.bottom + 4;
    if (top + rect.height > window.innerHeight - 8) top = Math.max(8, anchor.top - rect.height - 4);
    setPos({ top, left });
  }, [anchor, align]);

  useEffect(() => {
    if (!anchor) return;
    const close = (e: MouseEvent) => { if (!menu.current?.contains(e.target as Node) && !opener.current?.contains(e.target as Node)) setAnchor(null); };
    const key = (e: KeyboardEvent) => {
      const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); setAnchor(null); opener.current?.focus(); }
      else if (e.key === 'Tab') { setAnchor(null); opener.current?.focus(); }
      else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault(); e.stopImmediatePropagation();
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      } else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
        const ordered = [...buttons.slice(index + 1), ...buttons.slice(0, index + 1)];
        const match = ordered.find((button) => button.textContent?.trim().toLocaleLowerCase().startsWith(e.key.toLocaleLowerCase()));
        if (match) { e.preventDefault(); match.focus(); }
      }
    };
    const scroll = () => setAnchor(null);
    const deferred = setTimeout(() => window.addEventListener('mousedown', close), 0);
    const frame = requestAnimationFrame(() => { const buttons = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'); if (buttons?.length) buttons[openAtEnd.current ? buttons.length - 1 : 0].focus(); });
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', scroll);
    return () => { clearTimeout(deferred); cancelAnimationFrame(frame); window.removeEventListener('mousedown', close); window.removeEventListener('keydown', key, true); window.removeEventListener('resize', scroll); };
  }, [anchor]);

  return (
    <>
      {trigger({ onClick: (e) => { e.stopPropagation(); openAtEnd.current = false; opener.current = e.currentTarget as HTMLElement; setPos(null); setAnchor(anchor ? null : opener.current.getBoundingClientRect()); }, onKeyDown: (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); openAtEnd.current = e.key === 'ArrowUp'; opener.current = e.currentTarget as HTMLElement; setPos(null); setAnchor(opener.current.getBoundingClientRect()); } }, 'aria-expanded': Boolean(anchor), 'aria-haspopup': 'menu' })}
      {anchor && typeof document !== 'undefined' && createPortal(
        <div ref={menu} className="menu" role="menu" data-dialog-owner={opener.current?.closest('[role="dialog"]')?.id} style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }} onClick={(e) => e.stopPropagation()}>
          {items.map((item, i) => item.separator ? <div key={i} className="menu-sep" />
            : item.heading ? <div key={i} className="menu-label">{item.heading}</div>
              : (
                <button key={i} role="menuitem" tabIndex={-1} className={`menu-item${item.danger ? ' danger' : ''}`} disabled={item.disabled}
                  onClick={() => { setAnchor(null); opener.current?.focus(); item.onSelect?.(); }}>
                  {item.icon}<span className="grow">{item.label}</span>{item.hint && <span className="faint tiny">{item.hint}</span>}
                </button>
              ))}
        </div>,
        document.body,
      )}
    </>
  );
}
