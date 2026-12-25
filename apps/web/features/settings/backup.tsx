'use client';
import { isDesktopWorkspace, workspaceDownload } from '@/lib/desktop-fetch';
import { Download, Upload } from 'lucide-react';
import { useRef, useState, type MouseEvent } from 'react';
import { Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';

const tableLabels: Record<string, string> = {
  maps: '地图', map_nodes: '地图节点', tasks: '待办', journal_entries: '日记', workflows: '工作流', workflow_runs: '运行记录', inbox_items: '收件箱消息', conversations: '对话',
  chat_messages: '对话消息', health_metrics: '健康记录', daily_briefs: '日报', assets: '照片', invest_portfolios: '投资组合', invest_theses: '投资论点',
};

const sizeText = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** What is stored now, so the user knows what a backup will contain and roughly how large it is. */
function StoredSummary() {
  const { data } = useApi<{ counts: Record<string, number>; files: { count: number; bytes: number } }>('/backup/summary');
  if (!data) return null;
  const parts = ['maps', 'map_nodes', 'conversations', 'journal_entries', 'tasks', 'workflows', 'workflow_runs', 'inbox_items', 'health_metrics', 'daily_briefs']
    .filter((t) => data.counts[t]).map((t) => `${tableLabels[t]} ${data.counts[t]}`);
  return (
    <p className="small muted" style={{ marginTop: 8 }}>
      现在保存着：{parts.join('、') || '还没有数据'}；照片 {data.files.count} 张{data.files.count ? `（共 ${sizeText(data.files.bytes)}，会一起放进私有备份）` : ''}。
    </p>
  );
}

/** Download a full backup; restore one by adding the rows that are missing here. */
export function BackupSection() {
  const ui = useUi();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);

  const download = async (event: MouseEvent<HTMLAnchorElement>, mode: 'private' | 'shareable') => {
    if (!isDesktopWorkspace()) return;
    event.preventDefault(); if (busy) return; setBusy(true);
    try {
      await workspaceDownload(mode === 'private' ? '/api/backup' : '/api/backup?mode=shareable', mode === 'private' ? 'SunOS-backup.json' : 'SunOS-shareable-export.json');
    } catch (e) { ui.error(e); } finally { setBusy(false); }
  };

  const restore = async (file: File) => {
    if (!(await ui.confirm({ title: `从「${file.name}」恢复？`, message: '只补回缺少的内容，保留已有记录。备份中的模型服务、默认路由和定时流程也可能补入；后续请求会发送到这些服务的实际地址；标记为本机脚本的代码可按当前账号权限运行，恢复后请在设置中查看。', confirmLabel: '恢复' }))) return;
    setBusy(true);
    try {
      const body = JSON.parse(await file.text());
      const r = await api<{ inserted: number; tables: Record<string, { inserted: number }>; schedulingErrors?: string[]; warnings?: string[] }>('/backup/restore', { body });
      const parts = Object.entries(r.tables).filter(([t, v]) => v.inserted && tableLabels[t]).map(([t, v]) => `${tableLabels[t]} ${v.inserted}`);
      const restored = r.inserted ? `补回了 ${parts.join('、') || `${r.inserted} 条记录`}。` : '备份里的内容这里都已经有了，没有写入新数据。';
      setSummary([restored, ...(r.warnings ?? []), ...(r.schedulingErrors ?? [])].join(' '));
      invalidate('/');
    } catch (e) {
      ui.error(e instanceof SyntaxError ? new Error('文件不是有效的 JSON，请选择从 SunOS 导出的备份文件') : e);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  return (
    <section className="settings-section">
      <h2>数据备份</h2>
      <p>私有备份用于迁移和恢复，包含完整工作流配置；模型服务及投资数据服务的 API 密钥不导出，工作流网址和请求头中的凭据会保留，请勿公开分享。分享导出会保留网址查询参数名称及顺序（包括重复名称），并遮蔽所有参数值、清除网址用户名、密码和片段，以及遮蔽 HTTP 请求头的全部值；任意自由文本和网址路径中的内容仍可能包含敏感信息，需要你自行检查。此导出不用于恢复完整工作流。恢复时只补回缺少的内容。</p>
      <div className="row gap-12 wrap">
        <a className="btn" href="/api/backup" download onClick={(event) => void download(event, 'private')} aria-disabled={busy}><Download />下载私有备份</a>
        <a className="btn" href="/api/backup?mode=shareable" download onClick={(event) => void download(event, 'shareable')} aria-disabled={busy}><Download />下载分享导出</a>
        <button className="btn" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Spinner /> : <Upload />}从备份恢复</button>
        <input ref={input} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void restore(f); }} />
      </div>
      <StoredSummary />
      {summary && <p className="small" role="status" style={{ marginTop: 12 }}>{summary}</p>}
    </section>
  );
}
