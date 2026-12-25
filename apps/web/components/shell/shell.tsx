'use client';
import { applyTheme, readTheme, skins, type Mode, type Skin } from '@/lib/theme';
import { ConnectionBanner } from './connection';
import {
  CheckSquare, HeartPulse, Home, Inbox, Map as MapIcon, Menu as MenuIcon, MessageSquare, Moon, Newspaper, NotebookPen, Search, Settings, Sparkles, Sun, Workflow, Scale } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { useApi } from '@/lib/api';
import type { MapSummary } from '@/lib/types';
import { UiProvider } from '../ui/toast';
import { Dialog } from '../ui/dialog';
import { CommandPalette } from './command-palette';

const nav = [
  { href: '/', label: '今天', icon: Home },
  { href: '/health', label: '健康', icon: HeartPulse },
  { href: '/tasks', label: '待办', icon: CheckSquare },
  { href: '/maps', label: '探图', icon: MapIcon },
  { href: '/chat', label: '对话', icon: MessageSquare },
  { href: '/workflows', label: '流程', icon: Workflow },
  { href: '/journal', label: '日记', icon: NotebookPen },
  { href: '/inbox', label: '收件箱', icon: Inbox },
  { href: '/maps/brief', label: '日报', icon: Newspaper },
  { href: '/beliefs', label: '判断簿', icon: Scale },
];

const navGroups = [
  { title: '', items: [nav[0], nav[8], nav[7]] },
  { title: '生活', items: [nav[1], nav[2], nav[6]] },
  { title: '探索与自动化', items: [nav[3], nav[4], nav[9], nav[5]] },
];

const swatch: Record<string, string> = { life: 'var(--amber)', knowledge: 'var(--blue)', mind: 'var(--purple)' };

export function useTheme() {
  const [state, setState] = useState<{ theme: 'light' | 'dark'; mode: Mode; skin: Skin }>({ theme: 'light', mode: 'system', skin: 'default' });
  useEffect(() => {
    const sync = () => setState({ theme: document.documentElement.dataset.scheme === 'dark' ? 'dark' : 'light', ...readTheme() });
    sync();
    window.addEventListener('sunos-theme', sync);
    return () => window.removeEventListener('sunos-theme', sync);
  }, []);
  // A skin with a fixed scheme cannot change brightness, so switching mode returns to the standard skin.
  const setTheme = (mode: Mode) => { applyTheme(skins.find((x) => x.id === readTheme().skin)?.scheme ? { mode, skin: 'default' } : { mode }); };
  const setSkin = (skin: Skin) => { applyTheme({ skin }); };
  return { ...state, setTheme, setSkin };
}

type BriefRef = { id: string; day: string; createdAt: string; count: number; keywords: string[] };
/** 「10月23日」, plus the time when that day has more than one issue. */
export function briefLabel(b: { day: string; createdAt: string }, all: { day: string }[]) {
  const day = `${Number(b.day.slice(5, 7))}月${Number(b.day.slice(8, 10))}日`;
  if (all.filter((x) => x.day === b.day).length < 2) return day;
  const t = new Date(b.createdAt);
  return `${day} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
}

function BriefLink({ b, active, label }: { b: BriefRef; active: boolean; label: string }) {
  return (
    <Link href={`/maps/brief?id=${b.id}`} className={`nav-sub${active ? ' active' : ''}`} title={b.keywords.join('、')}>
      <Newspaper size={13} className="brief-swatch" /><span className="truncate grow">日报 · {label}</span>
      <span className="faint tiny">{b.count} 条</span>
    </Link>
  );
}
/** Reads ?id= for the highlight; kept in its own Suspense boundary so the sidebar still prerenders. */
function ActiveBriefLink({ b, label }: { b: BriefRef; label: string }) {
  const path = usePathname();
  const id = useSearchParams().get('id');
  return <BriefLink b={b} label={label} active={path === '/maps/brief' && id === b.id} />;
}

function Sidebar({ onSearch }: { onSearch: () => void }) {
  const path = usePathname();
  const { data: inbox } = useApi<{ unread: number }>('/inbox?summary=1', { refreshInterval: 30000 });
  const { data: tasks } = useApi<{ counts: { today: number } }>('/tasks?view=today', { refreshInterval: 60000 });
  const { data: maps } = useApi<{ items: MapSummary[] }>('/maps');
  const { data: briefs } = useApi<{ items: BriefRef[] }>('/brief/history?limit=5');
  // Maps and finished 日报 issues, newest first; at most 8 entries with up to 3 issues.
  const recent = [
    ...(maps?.items.slice(0, 8).map((m) => ({ type: 'map' as const, at: m.updatedAt, m })) ?? []),
    ...(briefs?.items.slice(0, 3).map((b) => ({ type: 'brief' as const, at: b.createdAt, b })) ?? []),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 8);
  const { theme, setTheme } = useTheme();
  // 日报 lives under /maps but is its own entry, so 探图 is not highlighted on it.
  const active = (href: string) => (href === '/' ? path === '/' : href === '/maps' ? path.startsWith('/maps') && !path.startsWith('/maps/brief') : path.startsWith(href));
  const counts: Record<string, number | undefined> = { '/inbox': inbox?.unread, '/tasks': tasks?.counts.today };

  return (
    <nav aria-label="主导航" className="sidebar">
      <div className="brand"><img className="brand-logo" src="/logo.png" alt="" width={30} height={30} />SunOS</div>
      <button className="search-trigger" onClick={onSearch}><Search />搜索或执行命令<span className="kbd">⌘K</span></button>
      {navGroups.map((group) => (
        <div key={group.title} className="nav-group">
          {group.title && <div className="nav-section">{group.title}</div>}
          {group.items.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} className={`nav-item${active(href) ? ' active' : ''}`}>
              <Icon />{label}{href === '/maps' && <Sparkles className="nav-key" aria-label="重要功能" />}{counts[href] ? <span className="count">{counts[href]}</span> : null}
            </Link>
          ))}
        </div>
      ))}
      {recent.length ? <div className="nav-section">最近的地图</div> : null}
      {recent.map((r) => r.type === 'map' ? (
        <Link key={r.m.id} href={`/maps/${r.m.id}`} className={`nav-sub${path === `/maps/${r.m.id}` ? ' active' : ''}`}>
          <span className="swatch" style={{ background: swatch[r.m.kind] }} /><span className="truncate grow">{r.m.title}</span>
          <span className="faint tiny">{r.m.stats?.percent ?? 0}%</span>
        </Link>
      ) : (
        <Suspense key={r.b.id} fallback={<BriefLink b={r.b} label={briefLabel(r.b, briefs?.items ?? [])} active={false} />}><ActiveBriefLink b={r.b} label={briefLabel(r.b, briefs?.items ?? [])} /></Suspense>
      ))}
      <div className="sidebar-footer">
        <Link href="/settings" className={`nav-item${active('/settings') ? ' active' : ''}`}><Settings />设置</Link>
        <button className="nav-item" style={{ border: 0, background: 'transparent', width: '100%' }} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun /> : <Moon />}{theme === 'dark' ? '浅色模式' : '深色模式'}
        </button>
      </div>
    </nav>
  );
}

const mobileTitles: [string, string][] = [['/maps/brief', '孙学日报'], ['/maps', '探图'], ['/tasks', '待办'], ['/health', '健康'], ['/journal', '日记'], ['/inbox', '收件箱'], ['/beliefs', '判断簿'], ['/workflows', '流程'], ['/settings', '设置']];
/** Pages with their own back button and toolbar: the app bars step aside, as a pushed screen does in a native app. */
const isDetailRoute = (path: string) => /^\/maps\/(?!brief(\/|$))[^/]+/.test(path) || /^\/workflows\/[^/]+/.test(path);
const isTabActive = (href: string, path: string) => (href === '/' ? path === '/' : href === '/maps' ? path.startsWith('/maps') && !path.startsWith('/maps/brief') : path.startsWith(href));

function MobileTopBar({ onSearch }: { onSearch: () => void }) {
  const path = usePathname();
  const { data: inbox } = useApi<{ unread: number }>('/inbox?summary=1', { refreshInterval: 30000 });
  // 对话 has its own bar with the history and new-conversation buttons.
  if (path.startsWith('/chat') || isDetailRoute(path)) return null;
  return (
    <header className="mobile-top">
      <img className="brand-logo" src="/logo.png" alt="" width={22} height={22} />
      <h1>{path === '/' ? '今天' : mobileTitles.find(([href]) => path.startsWith(href))?.[1] ?? 'SunOS'}</h1>
      <button className="mobile-top-btn" onClick={onSearch} aria-label="搜索或执行命令"><Search /></button>
      <Link href="/inbox" className="mobile-top-btn" aria-label={`收件箱${inbox?.unread ? `，${inbox.unread} 条未读` : ''}`}><Inbox />{inbox?.unread ? <span className="mobile-dot">{inbox.unread > 99 ? '99+' : inbox.unread}</span> : null}</Link>
    </header>
  );
}

function MobileBar({ onMenu, moreActive }: { onMenu: () => void; moreActive: boolean }) {
  const path = usePathname();
  const { data: tasks } = useApi<{ counts: { today: number } }>('/tasks?view=today', { refreshInterval: 60000 });
  const items = [nav[0], nav[2], nav[3], nav[4]];
  const rootOfMore = !items.some(({ href }) => isTabActive(href, path));
  if (isDetailRoute(path)) return null;
  return (
    <nav className="mobile-bar" aria-label="移动导航">
      {items.map(({ href, label, icon: Icon }) => (
        <Link key={href} href={href} className={isTabActive(href, path) ? 'active' : ''} aria-current={isTabActive(href, path) ? 'page' : undefined}>
          <span className="mobile-bar-icon"><Icon />{href === '/tasks' && tasks?.counts.today ? <span className="mobile-dot">{tasks.counts.today > 99 ? '99+' : tasks.counts.today}</span> : null}</span>{label}
        </Link>
      ))}
      <button onClick={onMenu} className={moreActive || rootOfMore ? 'active' : ''} aria-haspopup="dialog" aria-expanded={moreActive}><span className="mobile-bar-icon"><MenuIcon /></span>更多</button>
    </nav>
  );
}

/** Everything that does not fit the tab bar: the rest of the sections, recent maps and briefs, search and the theme. */
function MoreSheet({ open, onClose, onSearch }: { open: boolean; onClose: () => void; onSearch: () => void }) {
  const path = usePathname();
  const { data: inbox } = useApi<{ unread: number }>('/inbox?summary=1', { refreshInterval: 30000 });
  const { data: maps } = useApi<{ items: MapSummary[] }>('/maps');
  const { data: briefs } = useApi<{ items: BriefRef[] }>('/brief/history?limit=5');
  const { theme, setTheme } = useTheme();
  const sections = [nav[1], nav[6], nav[8], nav[7], nav[5], { href: '/settings', label: '设置', icon: Settings }];
  const recent = [
    ...(maps?.items.slice(0, 8).map((m) => ({ key: m.id, at: m.updatedAt, href: `/maps/${m.id}`, title: m.title, note: `${m.stats?.percent ?? 0}%`, color: swatch[m.kind] as string | null })) ?? []),
    ...(briefs?.items.slice(0, 3).map((b) => ({ key: b.id, at: b.createdAt, href: `/maps/brief?id=${b.id}`, title: `日报 · ${briefLabel(b, briefs.items)}`, note: `${b.count} 条`, color: null })) ?? []),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 8);
  return (
    <Dialog open={open} onClose={onClose} title="更多">
      <div className="more-grid" onClick={(e) => { if ((e.target as HTMLElement).closest('a')) onClose(); }}>
        {sections.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href} className={`more-cell${isTabActive(href, path) ? ' active' : ''}`}>
            <span className="mobile-bar-icon"><Icon />{href === '/inbox' && inbox?.unread ? <span className="mobile-dot">{inbox.unread}</span> : null}</span>{label}
          </Link>
        ))}
        <button className="more-cell" onClick={() => { onClose(); onSearch(); }}><span className="mobile-bar-icon"><Search /></span>搜索</button>
        <button className="more-cell" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><span className="mobile-bar-icon">{theme === 'dark' ? <Sun /> : <Moon />}</span>{theme === 'dark' ? '浅色' : '深色'}</button>
      </div>
      {recent.length > 0 && <div className="more-recent" onClick={(e) => { if ((e.target as HTMLElement).closest('a')) onClose(); }}>
        <div className="more-label">最近</div>
        {recent.map((r) => (
          <Link key={r.key} href={r.href} className="more-row">
            {r.color ? <span className="swatch" style={{ background: r.color }} /> : <Newspaper size={13} className="brief-swatch" />}
            <span className="truncate grow">{r.title}</span><span className="faint tiny">{r.note}</span>
          </Link>
        ))}
      </div>}
    </Dialog>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [more, setMore] = useState(false);
  const path = usePathname();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen((v) => !v); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <SWRConfig value={{ shouldRetryOnError: false, dedupingInterval: 1500 }}>
      <UiProvider>
        <a href="#main" className="skip-link">跳到主要内容</a>
        <ConnectionBanner />
        <div className={`app${isDetailRoute(path) ? ' detail-route' : ''}`}>
          <Sidebar onSearch={() => setPaletteOpen(true)} />
          <MobileTopBar onSearch={() => setPaletteOpen(true)} />
          <main id="main" tabIndex={-1} className="main">{children}</main>
          <MobileBar onMenu={() => setMore(true)} moreActive={more} />
        </div>
        <MoreSheet open={more} onClose={() => setMore(false)} onSearch={() => setPaletteOpen(true)} />
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </UiProvider>
    </SWRConfig>
  );
}

