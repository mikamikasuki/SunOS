'use client';
import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Dialog({ open, onClose, title, description, children, footer, size, center }: {
  open: boolean; onClose: () => void; title?: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode;
  size?: 'wide' | 'xwide'; center?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const isTop = () => Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).at(-1) === panel.current;
    const owns = (target: Node | null) => Boolean(target && (panel.current?.contains(target) || target instanceof Element && target.closest('[data-dialog-owner]')?.getAttribute('data-dialog-owner') === panel.current?.id));
    const focusable = () => Array.from(panel.current?.querySelectorAll<HTMLElement>('a[href], button, input:not([type=hidden]), textarea, select, [tabindex]') ?? []).filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length > 0);
    const onKey = (event: KeyboardEvent) => {
      if (!isTop()) return;
      if (event.key === 'Escape') { event.stopImmediatePropagation(); close.current(); }
      if (event.key === 'Tab') {
        const items = focusable();
        const first = items[0], last = items.at(-1);
        if (!first) { event.preventDefault(); panel.current?.focus(); }
        else if (event.shiftKey && (document.activeElement === first || !owns(document.activeElement))) { event.preventDefault(); last!.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !owns(document.activeElement))) { event.preventDefault(); first.focus(); }
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (isTop() && !owns(event.target as Node)) (focusable()[0] ?? panel.current)?.focus();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    const frame = requestAnimationFrame(() => {
      if (!isTop()) return;
      // On a phone, focusing a field would raise the keyboard over the sheet before anyone has read it.
      if (window.matchMedia('(max-width: 860px)').matches) { panel.current?.focus(); return; }
      const target = panel.current?.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]), textarea, select, button.btn-primary');
      (target ?? focusable()[0] ?? panel.current)?.focus();
    });
    return () => { cancelAnimationFrame(frame); window.removeEventListener('keydown', onKey); document.removeEventListener('focusin', onFocus); if (previous?.isConnected) previous.focus(); };
  }, [open]);
  if (!open || typeof document === 'undefined') return null;
  return createPortal(
    <div className={`overlay${center ? ' center-v' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} id={`${titleId}-panel`} tabIndex={-1} className={`dialog${size ? ` ${size}` : ''}`} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : '对话框'} aria-describedby={description ? descriptionId : undefined}>
        {(title || description) && (
          <div className="dialog-header">
            <div>
              {title && <h2 id={titleId}>{title}</h2>}
              {description && <p id={descriptionId}>{description}</p>}
            </div>
            <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="关闭"><X /></button>
          </div>
        )}
        {children && <div className="dialog-body">{children}</div>}
        {footer && <div className="dialog-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
