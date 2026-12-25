'use client';
import { applyTheme, skins } from '@/lib/theme';
import {
  CheckSquare, CircleDot, FileText, HeartPulse, Home, Inbox, Map as MapIcon, MessageSquare, Moon, Newspaper, NotebookPen, Palette, Plus, Search, Settings, Sparkles, Workflow,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api } from '@/lib/api';

interface Command { id: string; label: string; group: string; icon: ReactNode; sub?: string; run: () => void }

const typeIcon: Record<string, ReactNode> = {
  map: <MapIcon />, node: <CircleDot />, task: <CheckSquare />, workflow: <Workflow />, journal: <FileText />, conversation: <MessageSquare />, inbox: <Inbox />,
};

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ type: string; id: string; title: string; subtitle: string; href: string }[]>([]);
  const [active, setActive] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => { if (open) { setQuery(''); setResults([]); setActive(0); } }, [open]);

  useEffect(() => {
    setResults([]);
    setSearchError(null);
    if (!query.trim()) { setResults([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<{ items: typeof results }>(`/search?q=${encodeURIComponent(query)}`, { signal: controller.signal }).then((d) => { if (!controller.signal.aborted) setResults(d.items); }).catch((error) => { if (!controller.signal.aborted) { setResults([]); setSearchError(error instanceof Error ? error.message : '搜索失败，请重试'); } });
    }, 120);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  const go = (href: string) => () => { router.push(href); onClose(); };
  const commands = useMemo<Command[]>(() => {
    const base: Command[] = [
      { id: 'new-map', group: '创建', label: '用 AI 生成新地图', icon: <Sparkles />, run: go('/maps?new=1') },
      { id: 'new-task', group: '创建', label: '新建待办', icon: <Plus />, run: go('/tasks?new=1') },
      { id: 'new-journal', group: '创建', label: '写日记', icon: <NotebookPen />, run: go('/journal') },
      { id: 'new-workflow', group: '创建', label: '用 AI 创建工作流', icon: <Workflow />, run: go('/workflows?compose=1') },
      { id: 'go-today', group: '前往', label: '今天', icon: <Home />, run: go('/') },
      { id: 'go-tasks', group: '前往', label: '待办', icon: <CheckSquare />, run: go('/tasks') },
      { id: 'go-maps', group: '前往', label: '探图', icon: <MapIcon />, run: go('/maps') },
      { id: 'go-health', group: '前往', label: '健康', icon: <HeartPulse />, run: go('/health') },
      { id: 'go-brief', group: '前往', label: '孙学日报', icon: <Newspaper />, run: go('/maps/brief') },
      { id: 'go-chat', group: '前往', label: '对话', icon: <MessageSquare />, run: go('/chat') },
      { id: 'go-workflows', group: '前往', label: '工作流', icon: <Workflow />, run: go('/workflows') },
      { id: 'go-journal', group: '前往', label: '日记', icon: <NotebookPen />, run: go('/journal') },
      { id: 'go-inbox', group: '前往', label: '收件箱', icon: <Inbox />, run: go('/inbox') },
      { id: 'go-settings', group: '前往', label: '设置', icon: <Settings />, run: go('/settings') },
      { id: 'theme', group: '偏好', label: '切换深色 / 浅色', icon: <Moon />, run: () => {
        applyTheme({ mode: document.documentElement.dataset.scheme === 'dark' ? 'light' : 'dark' });
        onClose();
      } },
      ...skins.map((k) => ({ id: `skin-${k.id}`, group: '偏好', label: `主题：${k.label}`, sub: k.note, icon: <Palette />, run: () => { applyTheme({ skin: k.id }); onClose(); } })),
    ];
    const q = query.trim().toLowerCase();
    const filtered = q ? base.filter((c) => c.label.toLowerCase().includes(q)) : base;
    const found: Command[] = results.map((r) => ({ id: `${r.type}-${r.id}`, group: '搜索结果', label: r.title, sub: r.subtitle, icon: typeIcon[r.type], run: go(r.href) }));
    return [...found, ...filtered];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, results]);

  useEffect(() => { setActive(0); }, [commands.length]);
  useEffect(() => { list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }); }, [active]);

  if (!open || typeof document === 'undefined') return null;
  let lastGroup = '';
  return createPortal(
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label="命令面板">
        <div className="palette-input">
          <Search />
          <input autoFocus role="combobox" aria-label="搜索或选择命令" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={commands[active] ? `${listId}-${active}` : undefined} placeholder="搜索地图、节点、待办、工作流，或输入命令…" value={query} onChange={(e) => { setQuery(e.target.value); setResults([]); setActive(0); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.max(0, Math.min(a + 1, commands.length - 1))); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
              else if (e.key === 'Enter') { e.preventDefault(); commands[active]?.run(); }
            }} />
        </div>
        <div className="palette-list" ref={list} id={listId} role="listbox" aria-label="命令和搜索结果">
          {searchError && <div role="alert" className="small muted">{searchError}</div>}
          {!commands.length && <div className="empty compact"><p>没有找到「{query}」</p></div>}
          {commands.map((c, i) => {
            const header = c.group !== lastGroup ? <div className="palette-group">{c.group}</div> : null;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {header}
                <button id={`${listId}-${i}`} role="option" aria-selected={i === active} tabIndex={-1} className="palette-item" data-active={i === active} onMouseMove={() => setActive(i)} onClick={c.run}>
                  {c.icon}<span className="truncate">{c.label}</span>{c.sub && <span className="sub truncate">{c.sub}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="palette-footer"><span>↑↓ 选择</span><span>↵ 打开</span><span>esc 关闭</span></div>
      </div>
    </div>,
    document.body,
  );
}
