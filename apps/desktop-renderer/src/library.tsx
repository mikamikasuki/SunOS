import { useEffect, useState } from 'react';
import { errorText, invoke } from './native';

interface LocalFile { id: string; name: string; media_type: string; size: number; sha256: string; created_at: number }
interface FileData { file: LocalFile; data: string }
interface ArchivePreview { id: string; drafts: number; files: number; fileBytes: number; operations: number }

/** Native chooser and storage stay in the trusted renderer; imported bytes never go to the web iframe. */
export function LocalLibrary({ onRestored, onAttach }: { onRestored: () => Promise<void>; onAttach: (file: { name: string; text: string }) => void }) {
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [selected, setSelected] = useState<FileData | null>(null);
  const [preview, setPreview] = useState<ArchivePreview | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = async () => setFiles(await invoke<LocalFile[]>('desktop_files'));
  useEffect(() => { let active = true; void invoke<LocalFile[]>('desktop_files').then((items) => { if (active) setFiles(items); }).catch((e) => { if (active) setError(errorText(e)); }); return () => { active = false; }; }, []);
  const action = async (run: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try { await run(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const readable = selected && (selected.file.media_type.startsWith('text/') || /\.(md|txt|csv|json|log)$/i.test(selected.file.name));
  let text = '';
  let decoded = false;
  if (readable && selected) {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(selected.data), (char) => char.charCodeAt(0))); decoded = true; }
    catch { text = '无法按 UTF-8 文本显示；可导出后使用对应应用打开。'; }
  }
  return <section className="local-library">
    <h3>本机文件库</h3><p>导入会复制文件到当前设备，不会自动上传。导出使用系统文件对话框。</p>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <button disabled={busy} onClick={() => action(async () => { const result = await invoke<{ imported: LocalFile[]; errors: { index: number; name: string; code: string }[] }>('desktop_import_files'); await refresh(); setNotice(`已导入 ${result.imported.length} 个文件`); if (result.errors.length) setError(result.errors.map((item) => `第${item.index}个「${item.name}」：${item.code}`).join('；')); })}>导入文件</button>
    <button disabled={busy} onClick={() => action(refresh)}>刷新文件库</button>
    <ul>{files.map((file) => <li key={file.id}><button disabled={busy} onClick={() => action(async () => setSelected(await invoke<FileData>('desktop_read_file', { id: file.id })))}>{file.name}</button><small> {file.size.toLocaleString()} 字节</small></li>)}</ul>
    {selected && <section><h4>{selected.file.name}</h4>{readable ? <pre className="file-preview">{text}</pre> : <p>{selected.file.media_type || '二进制文件'} · {selected.file.size.toLocaleString()} 字节</p>}<button disabled={busy} onClick={() => action(async () => { const saved = await invoke<boolean>('desktop_export_file', { name: selected.file.name, data: selected.data }); if (saved) setNotice('文件已导出'); })}>导出此文件</button>{decoded && <button onClick={() => { onAttach({ name: selected.file.name, text }); setNotice('文本已附到本机对话；发送后才会交给选定模型'); }}>附到本机对话</button>}<button disabled={busy} onClick={() => { if (window.confirm(`删除本机导入的「${selected.file.name}」？原始文件会保留。`)) void action(async () => { await invoke('desktop_delete_file', { id: selected.file.id }); setSelected(null); await refresh(); setNotice('本机导入副本已删除'); }); }}>删除本机副本</button><button onClick={() => setSelected(null)}>关闭预览</button></section>}
    <h3>本机归档</h3>
    <button disabled={busy} onClick={() => action(async () => { if (await invoke<boolean>('desktop_export_archive')) setNotice('本机归档已导出'); })}>导出本机资料</button>
    <button disabled={busy} onClick={() => action(async () => { setPreview(await invoke<ArchivePreview | null>('desktop_preview_archive')); })}>选择归档并预览</button>
    {preview && <div><p>将导入 {preview.drafts} 个新草稿、{preview.files} 个文件（{preview.fileBytes.toLocaleString()} 字节）。{preview.operations} 条操作回执仅供查看，不会提交给服务。</p><button disabled={busy} onClick={() => action(async () => { await invoke('desktop_restore_archive', { id: preview.id }); setPreview(null); await refresh(); await onRestored(); setNotice('归档已导入为新的本机资料'); })}>导入为新资料</button><button disabled={busy} onClick={() => setPreview(null)}>取消</button></div>}
  </section>;
}
