export function localDate(date = new Date()): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return localDate(d);
}

const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** "今天" / "明天" / "昨天" / "周三" / "3月5日" relative to today. */
export function relativeDay(date: string | null | undefined): string {
  if (!date) return '';
  const today = localDate();
  const diff = Math.round((new Date(`${date}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / 86400000);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === -1) return '昨天';
  if (diff > 1 && diff < 7) return weekdays[new Date(`${date}T00:00:00`).getDay()];
  if (diff < 0 && diff > -7) return `${-diff} 天前`;
  const d = new Date(`${date}T00:00:00`);
  return d.getFullYear() === new Date().getFullYear() ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function isOverdue(date: string | null | undefined) {
  return Boolean(date && date < localDate());
}

export function longDate(date: string) {
  const d = new Date(`${date}T00:00:00`);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${weekdays[d.getDay()]}`;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '';
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 0) {
    const ahead = -seconds;
    if (ahead < 3600) return `${Math.max(1, Math.round(ahead / 60))} 分钟后`;
    if (ahead < 86400) return `${Math.round(ahead / 3600)} 小时后`;
    return `${Math.round(ahead / 86400)} 天后`;
  }
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} 小时前`;
  if (seconds < 86400 * 7) return `${Math.round(seconds / 86400)} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

export function clock(iso: string | null | undefined) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

export function duration(start: string | null, end: string | null) {
  if (!start) return '';
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export function money(usd: number | null | undefined) {
  if (usd == null || !Number.isFinite(usd)) return '未报告';
  if (!usd) return '$0';
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function tokens(n: number | null | undefined) {
  if (!n) return '0';
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
}

const cronNames: Record<string, string> = { '0': '日', '1': '一', '2': '二', '3': '三', '4': '四', '5': '五', '6': '六', '7': '日' };

/** Human-readable summary for the common cron shapes the editor produces. */
export function describeCron(cron: string | undefined): string {
  if (!cron) return '未设置';
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = parts;
  const time = /^\d+$/.test(min) && /^\d+$/.test(hour) ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}` : null;
  if (time && dom === '*' && mon === '*') {
    if (dow === '*') return `每天 ${time}`;
    if (dow === '1-5') return `工作日 ${time}`;
    if (/^[0-7](,[0-7])*$/.test(dow)) return `每周${dow.split(',').map((d) => cronNames[d]).join('、')} ${time}`;
  }
  if (time && /^\d+$/.test(dom) && mon === '*' && dow === '*') return `每月 ${dom} 日 ${time}`;
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && dow === '*') return `每小时第 ${min} 分`;
  if (/^\*\/\d+$/.test(min) && hour === '*') return `每 ${min.slice(2)} 分钟`;
  return cron;
}
