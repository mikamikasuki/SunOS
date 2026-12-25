const dayNames: Record<string, string> = { '0': '日', '1': '一', '2': '二', '3': '三', '4': '四', '5': '五', '6': '六', '7': '日' };

/** Human-readable summary for the common cron shapes. */
export function describeCron(cron: string | undefined): string {
  if (!cron) return '未设置';
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = parts;
  const time = /^\d+$/.test(min) && /^\d+$/.test(hour) ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}` : null;
  if (time && dom === '*' && mon === '*') {
    if (dow === '*') return `每天 ${time}`;
    if (dow === '1-5') return `工作日 ${time}`;
    if (/^[0-7](,[0-7])*$/.test(dow)) return `每周${dow.split(',').map((d) => dayNames[d]).join('、')} ${time}`;
  }
  if (time && /^\d+$/.test(dom) && mon === '*' && dow === '*') return `每月 ${dom} 日 ${time}`;
  if (/^\d+$/.test(min) && hour === '*' && dom === '*' && dow === '*') return `每小时第 ${min} 分`;
  return cron;
}
