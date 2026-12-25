/** Themes: a skin (palette and texture) plus a light/dark scheme. Some skins fix the scheme, the rest follow the mode. */

export type Mode = 'light' | 'dark' | 'system';
export type Skin = 'default' | 'paper' | 'ink' | 'glass' | 'starfield' | 'aurora';

export const skins: { id: Skin; label: string; note: string; scheme?: 'light' | 'dark' }[] = [
  { id: 'default', label: '标准', note: '干净的中性色，跟随浅色或深色模式' },
  { id: 'paper', label: '草稿纸', note: '米黄纸面和浅方格，适合长时间读写', scheme: 'light' },
  { id: 'ink', label: '水墨', note: '宣纸底色、墨色文字和朱砂强调色', scheme: 'light' },
  { id: 'glass', label: '液态玻璃', note: '半透明磨砂面板叠在柔和渐变上，跟随浅色或深色模式' },
  { id: 'starfield', label: '星空', note: '深蓝夜空和稀疏星点', scheme: 'dark' },
  { id: 'aurora', label: '极光', note: '深色底上的青绿与紫色光带', scheme: 'dark' },
];

export const MODE_KEY = 'sunos.theme';
export const SKIN_KEY = 'sunos.skin';

/** Inline script run before first paint; keep it in sync with applyTheme. */
export const themeScript = `try{var d=document.documentElement,m=localStorage.getItem('${MODE_KEY}')||'system',s=localStorage.getItem('${SKIN_KEY}')||'default',f={paper:'light',ink:'light',starfield:'dark',aurora:'dark'}[s];d.dataset.theme=s;d.dataset.scheme=f||(m==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):m)}catch(e){}`;

export function readTheme(): { mode: Mode; skin: Skin } {
  try {
    return { mode: (localStorage.getItem(MODE_KEY) as Mode) || 'system', skin: (localStorage.getItem(SKIN_KEY) as Skin) || 'default' };
  } catch { return { mode: 'system', skin: 'default' }; }
}

export function resolveScheme(mode: Mode, skin: Skin): 'light' | 'dark' {
  const fixed = skins.find((s) => s.id === skin)?.scheme;
  if (fixed) return fixed;
  if (mode === 'system') return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  return mode;
}

export function applyTheme(next: { mode?: Mode; skin?: Skin }) {
  const cur = readTheme();
  const mode = next.mode ?? cur.mode, skin = next.skin ?? cur.skin;
  try {
    if (mode === 'system') localStorage.removeItem(MODE_KEY); else localStorage.setItem(MODE_KEY, mode);
    if (skin === 'default') localStorage.removeItem(SKIN_KEY); else localStorage.setItem(SKIN_KEY, skin);
  } catch {}
  const d = document.documentElement;
  d.dataset.theme = skin;
  d.dataset.scheme = resolveScheme(mode, skin);
  window.dispatchEvent(new Event('sunos-theme'));
  return { mode, skin, scheme: d.dataset.scheme as 'light' | 'dark' };
}
