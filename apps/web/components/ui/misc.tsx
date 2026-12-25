'use client';
import { Check } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={`prose${className ? ` ${className}` : ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ href, children: c }) => <a href={href} target="_blank" rel="noreferrer noopener">{c}</a> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

export function Empty({ icon, title, children, action, compact }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <div className={`empty${compact ? ' compact' : ''}`}>
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Spinner({ large }: { large?: boolean }) {
  return <span className={`spinner${large ? ' lg' : ''}`} role="status" aria-label="加载中" />;
}

export function PageLoading() {
  return <div className="center" style={{ flex: 1, minHeight: 240, color: 'var(--text-3)' }}><Spinner large /></div>;
}

export function Skeleton({ height = 16, width = '100%', style }: { height?: number; width?: number | string; style?: React.CSSProperties }) {
  return <div className="skeleton" style={{ height, width, ...style }} />;
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={(e) => { e.stopPropagation(); onChange(!checked); }} />;
}

export function CheckButton({ checked, onChange, priority, label }: { checked: boolean; onChange: (v: boolean) => void; priority?: number; label?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label ?? (checked ? '标记为未完成' : '标记为完成')}
      className={`check${!checked && priority ? ` p${priority}` : ''}`} onClick={(e) => { e.stopPropagation(); onChange(!checked); }}>
      <Check strokeWidth={3} />
    </button>
  );
}

export function Progress({ value, tone }: { value: number; tone?: 'green' }) {
  return <div className={`progress${tone ? ` ${tone}` : ''}`}><span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></div>;
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; label?: string; options: { value: T; label: ReactNode; icon?: ReactNode }[] }) {
  return (
    <div className="seg" role="group" aria-label={label ?? (options.map((option) => typeof option.label === 'string' ? option.label : '').filter(Boolean).join(' / ') || '选项切换')}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.icon}{o.label}</button>
      ))}
    </div>
  );
}

export function Field({ label, help, children }: { label: ReactNode; help?: ReactNode; children: ReactNode }) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const caption = useRef<HTMLLabelElement>(null);
  const controlSerial = useRef(0);
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const bind = () => {
    const controls = [...root.querySelectorAll<HTMLElement>('input:not([type=hidden]), select, textarea, [role="combobox"], [role="slider"], [role="textbox"], [role="spinbutton"], [role="checkbox"], [role="switch"], [role="radiogroup"], [contenteditable="true"]')].filter((control) => control.closest('.field') === root);
    controls.forEach((control, index) => {
      if (!control.id) control.id = `${id}-control-${controlSerial.current++}`;
      if (index === 0 && caption.current) {
        if (['INPUT', 'SELECT', 'TEXTAREA'].includes(control.tagName)) caption.current.htmlFor = control.id;
        else caption.current.removeAttribute('for');
      }
      if (!control.hasAttribute('aria-label') && !control.hasAttribute('aria-labelledby')) control.setAttribute('aria-labelledby', `${id}-label`);
      const described = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((value) => value && value !== `${id}-help`);
      if (help) described.push(`${id}-help`);
      if (described.length) control.setAttribute('aria-describedby', described.join(' ')); else control.removeAttribute('aria-describedby');
    });
    if (!controls.length) caption.current?.removeAttribute('for');
    };
    bind();
    const observer = new MutationObserver(bind);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['role', 'type', 'contenteditable'] });
    return () => observer.disconnect();
  });
  return (
    <div ref={container} className="field" role="group" aria-labelledby={`${id}-label`}>
      <label ref={caption} id={`${id}-label`}>{label}</label>
      {children}
      {help && <span id={`${id}-help`} className="help">{help}</span>}
    </div>
  );
}
