import { useRef, useState } from 'react';
import { errorText, invoke } from './native';

interface Model { name: string; digest: string; size?: number }
interface Job { id: string; model: string; state: string; phase?: string; completed?: number; total?: number; errorCode?: string }
interface Update { state: string; id?: string; version?: string; body?: string }
export function LocalModels({ attachment, onDetach }: { attachment: { name: string; text: string } | null; onDetach: () => void }) {
  const [models, setModels] = useState<Model[]>([]);
  const [selection, setSelection] = useState('');
  const [effort, setEffort] = useState('none');
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [name, setName] = useState('');
  const [digest, setDigest] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [update, setUpdate] = useState<Update | null>(null);
  const [process, setProcess] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [chatting, setChatting] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<string | null>(null);
  const action = async (run: () => Promise<void>) => { setBusy(true); setError(''); try { await run(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } };
  const load = async () => { const result = await invoke<{ models: Model[] }>('desktop_models'); setModels(result.models ?? []); };
  const chat = async () => {
    const model = models.find((item) => item.name === selection);
    if (!model) { setError('请选择已读取的本机模型'); return; }
    const id = crypto.randomUUID(); request.current = id; setChatting(true); setError('');
    try { const result = await invoke<{ text: string; model: string; revision: string }>('desktop_local_chat', { id, model: model.name, revision: model.digest, text: attachment ? `${prompt}\n\n附件：${attachment.name}\n${attachment.text}` : prompt, effort }); setAnswer(`${result.model}\n${result.text}`); }
    catch (e) { setError(errorText(e)); } finally { if (request.current === id) request.current = null; setChatting(false); }
  };
  return <section className="local-library"><h3>本机 Ollama</h3><p>选择本机已安装模型后发送；连接或模型不可用时会显示错误。</p>
    {error && <p role="alert">{error}</p>}
    <button disabled={busy} onClick={() => action(load)}>读取本机模型</button>
    <label>模型<select value={selection} onChange={(e) => setSelection(e.target.value)}><option value="">请选择</option>{models.map((model) => <option key={`${model.name}:${model.digest}`} value={model.name}>{model.name}</option>)}</select></label>
    <label>推理<select value={effort} onChange={(e) => setEffort(e.target.value)}><option value="none">关闭思考</option><option value="medium">启用思考</option></select></label>
    <label>消息<textarea rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} /></label>
    {attachment && <p>已附本机文件：{attachment.name}<button onClick={onDetach}>移除附件</button></p>}
    <button disabled={chatting || !selection || (!prompt.trim() && !attachment)} onClick={chat}>{chatting ? '生成中…' : '发送到本机模型'}</button>
    {chatting && <button onClick={() => { const id = request.current; if (id) void invoke('desktop_cancel', { id }).catch((e) => setError(errorText(e))); }}>取消生成</button>}
    {answer && <pre className="file-preview">{answer}</pre>}
    <button disabled={busy || chatting || !selection} onClick={() => { const model = models.find((item) => item.name === selection); if (model && window.confirm(`删除本机模型 ${model.name}？`)) void action(async () => { await invoke('desktop_model_delete', { name: model.name, digest: model.digest, consent: true }); setSelection(''); await load(); }); }}>删除选定模型</button>
    <details><summary>模型下载与进程</summary>
      <label>模型名称<input value={name} onChange={(e) => setName(e.target.value)} /></label><label>发布方 SHA-256 digest<input value={digest} onChange={(e) => setDigest(e.target.value)} /></label>
      <button disabled={busy || !name || !digest} onClick={() => action(async () => { await invoke('desktop_model_pull', { name: name.trim(), expectedDigest: digest.trim().replace(/^sha256:/, ''), consent: true }); setJobs(await invoke<Job[]>('desktop_model_jobs')); })}>下载此模型</button>
      <button disabled={busy} onClick={() => action(async () => setJobs(await invoke<Job[]>('desktop_model_jobs')))}>刷新下载进度</button>
      {jobs.map((job) => <p key={job.id}>{job.model} · {job.state} {job.phase} {job.completed ?? ''}{job.total ? ` / ${job.total}` : ''} {job.errorCode}{job.state === 'downloading' && <button onClick={() => action(async () => { await invoke('desktop_model_cancel', { id: job.id }); setJobs(await invoke<Job[]>('desktop_model_jobs')); })}>取消下载</button>}</p>)}
      <button disabled={busy} onClick={() => action(async () => setProcess(await invoke('desktop_model_process', { action: 'status' })))}>查看进程</button>
      <button disabled={busy} onClick={() => action(async () => setProcess(await invoke('desktop_model_process', { action: 'start' })))}>启动本机 Ollama</button>
      <button disabled={busy} onClick={() => { if (window.confirm('停止由 SunOS 启动的 Ollama 进程？正在使用它的任务可能中断。')) void action(async () => setProcess(await invoke('desktop_model_process', { action: 'stop' }))); }}>停止 SunOS 管理的进程</button>
      {process !== null && <pre className="file-preview">{JSON.stringify(process, null, 2)}</pre>}
    </details>
    <h3>应用更新</h3><button disabled={busy} onClick={() => action(async () => setUpdate(await invoke<Update>('desktop_check_update')))}>检查更新</button>
    {update && <div><p>{update.state === 'up_to_date' ? '当前已是最新版本' : `可用版本 ${update.version ?? ''}`}</p>{update.body && <pre className="file-preview">{update.body}</pre>}{update.id && <button disabled={busy} onClick={() => { if (window.confirm(`安装 ${update.version} 并重启 SunOS？请先保存未完成的编辑。`)) void action(async () => { await invoke('desktop_install_update', { id: update.id, consent: true }); }); }}>安装并重启</button>}</div>}
  </section>;
}
