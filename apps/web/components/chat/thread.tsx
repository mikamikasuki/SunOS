'use client';
import { ArrowUp, Atom, CalendarHeart, Pencil, Square, Undo2, CandlestickChart, Check, CheckSquare, CircleSlash, ExternalLink, HeartPulse, LayoutGrid, Map as MapIcon, Newspaper, Play, Radar, Scale, Sparkles, Target, TriangleAlert, Wallet, Wand2, Workflow, NotebookPen, GitFork, Inbox } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Markdown, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { readDraft, useDraftSaver, writeDraft } from '@/lib/draft';
import { LawChecks } from '@/features/thinking/law-checks';
import { DecisionCalcCard } from '@/features/thinking/decision-calc';
import { VerifiedClaims } from '@/features/thinking/verified-claims';
import { OpposingCaseCard } from '@/features/thinking/opposing-case';
import { TwoPathsView } from '@/features/thinking/two-paths';
import { FirstPrinciplesView, type FirstPrinciples } from '@/features/thinking/first-principles';
import { api, apiStream, invalidate, useApi } from '@/lib/api';
import type { ChatContext, ChatMessage, Conversation, ModelRef, Proposal } from '@/lib/types';
import { useIsMobile } from '@/lib/use-mobile';
import { editableKinds, ProposalEditor } from './proposal-editor';
import { AskCard } from './ask-card';
import { ChatBlocks } from './blocks';
import { MemoryCard } from './memory-card';
import { RunProgress } from './run-progress';
import { MessageActions } from './message-actions';
import { OptimismBadge, StakeBadge } from '@/components/evidence';
import { errorAction, runErrorAction } from '@/lib/error-actions';

const kindMeta: Record<string, { label: string; icon: typeof Wand2; tone: string }> = {
  create_scout: { label: '派出斥候', icon: Radar, tone: 'teal' }, update_scout: { label: '调整斥候', icon: Radar, tone: 'teal' },
  create_workflow: { label: '新建流程', icon: Workflow, tone: 'accent' }, update_workflow: { label: '修改流程', icon: Workflow, tone: 'accent' }, run_workflow: { label: '运行流程', icon: Play, tone: 'accent' },
  create_map: { label: '新建探图', icon: MapIcon, tone: 'blue' }, add_map_nodes: { label: '补充地图', icon: MapIcon, tone: 'blue' },
  set_health_goal: { label: '健康目标', icon: Target, tone: 'pink' }, log_health: { label: '健康记录', icon: HeartPulse, tone: 'pink' }, log_workout: { label: '训练记录', icon: HeartPulse, tone: 'pink' }, add_tasks: { label: '添加待办', icon: CheckSquare, tone: 'green' },
  create_invest_map: { label: '投资分析', icon: CandlestickChart, tone: 'green' }, run_invest_analysis: { label: '深度分析', icon: CandlestickChart, tone: 'green' },
  set_kit: { label: '生活模块', icon: LayoutGrid, tone: 'green' }, log_money: { label: '记账', icon: Wallet, tone: 'teal' }, add_date: { label: '重要日子', icon: CalendarHeart, tone: 'pink' },
  write_journal: { label: '写日记', icon: NotebookPen, tone: 'teal' },
  handle_inbox: { label: '处理收件箱', icon: Inbox, tone: 'teal' },
  use_template: { label: '启用流程', icon: Workflow, tone: 'accent' },
  check_training: { label: '孙学修炼', icon: CheckSquare, tone: 'accent' }, mark_learned: { label: '标记学完', icon: MapIcon, tone: 'blue' },
  record_belief: { label: '记进判断簿', icon: Scale, tone: 'purple' }, review_belief: { label: '复查判断', icon: Scale, tone: 'purple' }, update_tasks: { label: '修改待办', icon: CheckSquare, tone: 'green' },
  generate_brief: { label: '孙学日报', icon: Newspaper, tone: 'amber' }, research_reality: { label: '真实反馈', icon: Scale, tone: 'amber' },
};

function mergeProposalUpdate(current: ChatMessage, incoming: ChatMessage): ChatMessage {
  return { ...incoming, proposals: incoming.proposals.map((proposal, index) => {
    const saved = current.proposals[index];
    if (saved && saved.status !== 'pending' && proposal.status === 'pending') return saved;
    if (saved?.status === 'pending' && saved.result && proposal.status === 'pending' && !proposal.result) return saved;
    return proposal;
  }) };
}

function ProposalCard({ message, index, proposal, onChange, onApplied }: { message: ChatMessage; index: number; proposal: Proposal; onChange: (m: ChatMessage) => void; onApplied?: (p: Proposal) => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState<'apply' | 'discard' | 'undo' | 'preview' | null>(null);
  const [editing, setEditing] = useState(false);
  const created = proposal.result?.created;
  const undoable = proposal.status === 'applied' && Boolean(created?.ids.length) && Date.now() - Date.parse(created!.at) < 24 * 3_600_000;
  const editable = proposal.status === 'pending' && editableKinds.includes(proposal.kind) && Boolean(proposal.args);
  const previewable = proposal.status === 'pending' && proposal.kind === 'create_workflow' && !proposal.args?.draft;
  const preview = async () => {
    setBusy('preview');
    try { onChange(await api<ChatMessage>(`/chat/messages/${message.id}/proposals/${index}/preview`, { body: {} })); }
    catch (e) { ui.error(e); } finally { setBusy(null); }
  };
  const saveEdit = async (args: Record<string, any>) => {
    try { onChange(await api<ChatMessage>(`/chat/messages/${message.id}/proposals/${index}`, { method: 'PATCH', body: { args } })); setEditing(false); }
    catch (e) { ui.error(e); }
  };
  const scoutCreated = proposal.kind === 'create_scout' && proposal.status === 'pending' && Boolean(proposal.result?.href?.match(/^\/workflows\/[0-9a-f-]{36}$/i));
  const act = async (action: 'apply' | 'discard' | 'undo') => {
    setBusy(action);
    try {
      const updated = await api<ChatMessage>(`/chat/messages/${message.id}/proposals/${index}/${action}`, { body: {} });
      onChange(updated);
      const p = updated.proposals[index];
      if (p.status === 'applied') { ui.toast(p.result?.message ?? '已完成', 'success'); void invalidate('/maps', '/workflows', '/tasks', '/dashboard', '/lifestyle', '/brief', '/journal', '/health'); onApplied?.(p); }
      if (p.status === 'failed') ui.toast(p.result?.message ?? '执行失败', 'error');
      if (p.status === 'undone') { ui.toast(p.result?.message ?? '已撤销', 'success'); void invalidate('/tasks', '/dashboard', '/lifestyle', '/journal', '/health'); }
    } catch (e) {
      ui.error(e);
      try {
        const saved = await api<ChatMessage>(`/chat/messages/${message.id}`);
        onChange(saved);
        if (saved.proposals[index]?.status === 'applied') void invalidate('/maps', '/workflows', '/tasks', '/dashboard', '/lifestyle', '/brief', '/journal', '/health');
      } catch { /* Keep the current card if the server is still unavailable. */ }
    } finally { setBusy(null); }
  };
  return (
    <div className={`proposal proposal-${proposal.status}`}>
      <div className="proposal-head">
        {(() => { const k = kindMeta[proposal.kind] ?? { label: '操作', icon: Wand2, tone: 'accent' }; const Icon = k.icon; return <span className={`proposal-kind tone-${k.tone}`}><Icon size={13} />{k.label}</span>; })()}
        <span className="strong small grow">{proposal.title}</span>
        {proposal.status === 'applied' && <span className="badge badge-green"><Check />已应用</span>}
        {proposal.status === 'discarded' && <span className="badge"><CircleSlash />未采用</span>}
        {proposal.status === 'undone' && <span className="badge"><Undo2 />已撤销</span>}
        {proposal.edited && proposal.status === 'pending' && <span className="badge">已修改</span>}
        {proposal.status === 'failed' && <span className="badge badge-red"><TriangleAlert />失败</span>}
        {scoutCreated && <span className="badge">已创建 · 可继续</span>}
      </div>
      {editing && <ProposalEditor proposal={proposal} onSave={saveEdit} onCancel={() => setEditing(false)} />}
      {!editing && proposal.changes.length > 0 && <ul className="proposal-changes">{proposal.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
      {proposal.result && (
        <div className={`small ${proposal.status === 'failed' ? '' : 'muted'}`} style={proposal.status === 'failed' ? { color: 'var(--red)' } : undefined}>
          {proposal.result.message}{proposal.result.href && <> · <Link href={proposal.result.href} className="link">查看 <ExternalLink size={11} style={{ display: 'inline' }} /></Link></>}
        </div>
      )}
      {proposal.status === 'applied' && proposal.result?.href?.match(/[?&]run=([0-9a-f-]{36})/i) && <RunProgress runId={proposal.result.href.match(/[?&]run=([0-9a-f-]{36})/i)![1]} />}
      {undoable && (
        <div className="row end gap-6">
          <button className="btn btn-ghost btn-sm" onClick={() => act('undo')} disabled={Boolean(busy)}>{busy === 'undo' ? <Spinner /> : <Undo2 />}撤销</button>
        </div>
      )}
      {proposal.status === 'pending' && !editing && (
        <div className="row end gap-6">
          {editable && <button className="btn btn-ghost btn-sm" onClick={() => setEditing(true)} disabled={Boolean(busy)}><Pencil />修改</button>}
          {previewable && <button className="btn btn-ghost btn-sm" onClick={preview} disabled={Boolean(busy)} title="先生成流程看看有哪些步骤，应用时用的就是这一份">{busy === 'preview' ? <><Spinner />生成中…</> : <><Workflow />先看看流程</>}</button>}
          <button className="btn btn-ghost btn-sm" onClick={() => act('discard')} disabled={Boolean(busy)}>{scoutCreated ? '保留斥候' : '不用了'}</button>
          <button className="btn btn-primary btn-sm" onClick={() => act('apply')} disabled={Boolean(busy)}>{busy === 'apply' ? <Spinner /> : <Check />}{scoutCreated ? '继续处理' : '应用'}</button>
        </div>
      )}
    </div>
  );
}

/** Same pre-filter as the server's thinking/decision.ts: these questions run extra steps and take longer. */
const decisionLike = /要不要|该不该|应不应该|值不值得|值得.{0,6}吗|前景|好找工作|还能(做|干|赚)|能不能(做|干|赚|找)|划算|还有机会|怎么选|选.{1,12}还是|转行|辞职|跳槽|考研|考公|买房|卖房|创业|入行|投资.{0,6}吗|加盟|回本|开(一家|个|家)?[^，。？?]{0,6}店/;

/** While a decision question is being answered, say what is happening instead of an unexplained wait. */
function DecisionHint({ text }: { text: string }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!decisionLike.test(text)) return;
    const timers = [setTimeout(() => setStep(1), 4000), setTimeout(() => setStep(2), 15000), setTimeout(() => setStep(3), 40000)];
    return () => timers.forEach(clearTimeout);
  }, [text]);
  if (!step) return null;
  const hint = ['', '这是一个需要下判断的问题，正在拆解它取决于什么…', '正在核对最近的数据和来源，并算清代价…', '还在核对，复杂的问题需要一分钟左右…'][step];
  return <div className="tiny faint" style={{ marginTop: 4 }}>{hint}</div>;
}

interface Stage { label: string; at: number }

/** What the reply is doing right now, from the server's progress events; earlier steps stay listed as done. */
function StageList({ stages }: { stages: Stage[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const last = stages.at(-1);
  const seconds = last ? Math.max(0, Math.round((now - last.at) / 1000)) : 0;
  return (
    <ol className="chat-stages" aria-live="polite">
      {stages.map((s, i) => (
        <li key={i} className={i === stages.length - 1 ? 'current' : 'done'}>
          {i === stages.length - 1 ? <Spinner /> : <Check size={12} />}
          <span>{s.label}{i === stages.length - 1 && seconds >= 3 ? ` · ${seconds} 秒` : ''}</span>
        </li>
      ))}
    </ol>
  );
}

/** Applies every pending proposal of one reply in order; a failure is shown on its card and the rest still run. */
function ApplyAll({ message, onChange, onApplied }: { message: ChatMessage; onChange: (m: ChatMessage) => void; onApplied?: (p: Proposal) => void }) {
  const ui = useUi();
  const [busy, setBusy] = useState(false);
  const pending = message.proposals.map((p, i) => ({ p, i })).filter(({ p }) => p.status === 'pending' && !(p.kind === 'create_scout' && p.result?.href));
  if (pending.length < 2) return null;
  const run = async () => {
    setBusy(true);
    let latest = message, applied = 0, failed = 0;
    for (const { i } of pending) {
      try {
        latest = await api<ChatMessage>(`/chat/messages/${message.id}/proposals/${i}/apply`, { body: {} });
        onChange(latest);
        if (latest.proposals[i].status === 'applied') { applied++; onApplied?.(latest.proposals[i]); } else failed++;
      } catch { failed++; }
    }
    try { onChange(await api<ChatMessage>(`/chat/messages/${message.id}`)); } catch { /* cards keep their last state */ }
    void invalidate('/maps', '/workflows', '/tasks', '/dashboard', '/lifestyle', '/brief', '/journal', '/health');
    ui.toast(failed ? `已应用 ${applied} 个，${failed} 个没有完成，见各自的卡片` : `已应用 ${applied} 个`, failed ? 'error' : 'success');
    setBusy(false);
  };
  return <div className="row end"><button className="btn btn-primary btn-sm" onClick={run} disabled={busy}>{busy ? <Spinner /> : <Check />}全部应用（{pending.length}）</button></div>;
}

/** A source line with its web addresses shown as short, clickable site names instead of long raw URLs. */
function SourceText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s；;，,）)]+)/g).filter((p) => p && !/^\s*[；;，,]\s*$/.test(p));
  return <>{parts.map((p, i) => {
    if (!/^https?:\/\//.test(p)) return <span key={i}>{p.trim()}</span>;
    let host = p;
    try { host = new URL(p).hostname.replace(/^www\./, ''); } catch { /* keep the raw text */ }
    return <a key={i} className="link" href={p} target="_blank" rel="noreferrer noopener" title={p}>{host}</a>;
  }).reduce<React.ReactNode[]>((all, node, i) => (i ? [...all, ' ', node] : [node]), [])}</>;
}

export function MessageView({ message, onChange, onApplied, onAnswer, onFollowup, onRetry, onErrorRetry, onRetake, latest = false, busy = false, question }: { message: ChatMessage; question?: string; onChange: (m: ChatMessage) => void; onApplied?: (p: Proposal) => void; onAnswer?: (text: string, values: Record<string, string>, messageId: string) => void; onFollowup?: (text: string) => void; onRetry?: () => void; onErrorRetry?: () => void; onRetake?: (mode: 'regenerate' | 'edit') => void; latest?: boolean; busy?: boolean }) {
  if (message.role === 'user') return <div className="msg msg-user"><div className="bubble">{message.content}</div>{onRetry && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={onRetry}>重试</button>}</div>;
  return (
    <div className="msg msg-assistant">
      <div className="avatar"><Sparkles size={14} /></div>
      <div className="grow" style={{ minWidth: 0 }}>
        {/* The text of a 「/两条路」 reply is kept for export and search; on screen the card below shows it. */}
        {message.twoPaths && message.content.startsWith('**传统路径：') ? null : <Markdown>{message.content}</Markdown>}
        {(() => { const action = errorAction(message.error?.code); return action ? <div className="row gap-6" style={{ marginTop: 6 }}><button className="btn btn-sm" onClick={() => runErrorAction(action, onErrorRetry)}>{action.label}</button></div> : null; })()}
        {message.blocks?.length ? <ChatBlocks blocks={message.blocks} /> : null}
        {message.opposing ? <OpposingCaseCard c={message.opposing} /> : null}
        {/* A 「/两条路」 reply: the two columns replace reading the same content as plain text. */}
        {/* The assistant decided this question calls for the comparison (server: thinking/route-analysis.ts). */}
        {message.twoPaths ? <div className="card card-pad" style={{ marginTop: 10 }}><div className="small strong" style={{ marginBottom: 8 }}><GitFork size={14} /> 两条路：传统的选择和孙学的选择</div><TwoPathsView data={message.twoPaths} /></div> : null}
        {message.structure ? <details className="fp-details" open><summary className="small">这件事背后的结构：谁受益、谁受损</summary><div style={{ marginTop: 10 }}><Markdown>{message.structure}</Markdown></div></details> : null}
        {message.suggest && onFollowup ? <div className="card card-pad" style={{ marginTop: 10 }}><div className="small">这个问题适合从最底层的事实重新推一遍{message.suggest.reason ? `：${message.suggest.reason}` : '。'}</div><button className="btn btn-sm" style={{ marginTop: 6 }} disabled={busy} onClick={() => onFollowup(`用第一性原理把这个问题推一遍：${message.suggest!.topic}`)}><Atom size={14} />用第一性原理推一遍（约两分钟）</button></div> : null}
        {message.verified?.length ? <VerifiedClaims claims={message.verified} /> : null}
        {message.calc ? <DecisionCalcCard calc={message.calc} question={question} /> : null}
        {message.lawChecks?.length ? <LawChecks checks={message.lawChecks} /> : null}
        {message.sources?.length ? (
          <ol className="chat-sources" aria-label="来源">
            {message.sources.map((src) => (
              <li key={src.n}><span className="faint">[{src.n}]</span> <SourceText text={src.source} />{src.date ? ` · ${src.date}` : ''} · <span className="faint">{src.dataType}</span>
                {src.stake && <StakeBadge />}
                {src.weak && <OptimismBadge failed />}
              </li>
            ))}
          </ol>
        ) : null}
        {message.proposals.map((p, i) => <ProposalCard key={i} message={message} index={i} proposal={p} onChange={onChange} onApplied={onApplied} />)}
        <ApplyAll message={message} onChange={onChange} onApplied={onApplied} />
        {message.memory?.facts.length ? <MemoryCard message={message} onChange={onChange} /> : null}
        {/* A first-principles reply keeps the full analysis; the reply text is its summary. */}
        {message.firstPrinciples ? <details className="fp-details"><summary className="small">展开完整的第一性原理分析</summary><div style={{ marginTop: 10 }}><FirstPrinciplesView fp={message.firstPrinciples as FirstPrinciples} /></div></details> : null}
        {!message.error && <MessageActions message={message} latest={latest} busy={busy} onChange={onChange} onRetake={onRetake} />}
        {onFollowup && !message.error && !message.firstPrinciples && message.content.length > 80 ? <button className="btn btn-ghost btn-sm fp-again" disabled={busy} onClick={() => onFollowup('用第一性原理把上面这个问题推一遍')}><Atom size={14} />用第一性原理推一遍</button> : null}
        {onFollowup && !message.error && !message.firstPrinciples && !message.twoPaths && message.content.length > 80 ? <button className="btn btn-ghost btn-sm fp-again" disabled={busy} onClick={() => onFollowup('把上面这件事按传统的选择和孙学的选择对比一下')}><GitFork size={14} />对比传统的选择和孙学的选择</button> : null}
        {onFollowup && message.followups?.length ? <div className="followups" aria-label="可以接着问">{message.followups.map((f) => <button key={f} className="followup" disabled={busy} onClick={() => onFollowup(f)}>{f}</button>)}</div> : null}
        {message.ask && (onAnswer || message.ask.answers) && <AskCard ask={message.ask} busy={busy} onAnswer={(text, values) => onAnswer?.(text, values, message.id)} />}
      </div>
    </div>
  );
}

export function Composer({ onSend, onStop, busy, placeholder, model, onModel, autoFocus, draft, draftKey }: { onSend: (text: string) => void | boolean | Promise<void | boolean>; onStop?: () => void; busy: boolean; placeholder?: string; model: ModelRef | null; onModel: (m: ModelRef | null) => void; autoFocus?: boolean; draft?: string | null; draftKey?: string }) {
  const mobile = useIsMobile();
  const [text, setText] = useState(draft ?? '');
  useEffect(() => { if (draft) { setText(draft); requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(draft.length, draft.length); } }); } }, [draft]);
  const ref = useRef<HTMLTextAreaElement>(null);
  // A message typed but not sent is kept on this device per conversation, so a reload or leaving the page keeps it.
  useEffect(() => { if (!draftKey || draft) return; const saved = readDraft<string>(draftKey); if (saved) setText(saved); }, [draftKey]);
  useDraftSaver(draftKey ?? '', text, !draftKey || !text.trim());
  const sending = useRef(false);
  const send = async () => {
    const original = text;
    const t = original.trim();
    if (!t || busy || sending.current) return;
    sending.current = true;
    try {
      // The message is on its way (and saved with the conversation), so a reload mid-reply must not offer it again;
      // the draft comes back only if sending fails.
      const key = draftKey;
      if (key) writeDraft(key, null);
      if (await onSend(t) === false) { if (key) writeDraft(key, original); return; }
      setText((current) => current === original ? '' : current);
    } finally { sending.current = false; }
  };
  // 「/」 at the start lists the quick commands; picking one fills in its example to edit.
  const commandQuery = /^[/／](\S*)$/.exec(text.trim())?.[1];
  const { data: commands } = useApi<{ items: { name: string; usage: string; example: string }[] }>(commandQuery !== undefined ? '/chat/commands' : null);
  const matches = commandQuery !== undefined ? (commands?.items ?? []).filter((c) => c.name.startsWith(commandQuery)) : [];
  return (
    <div className="chat-composer">
      {matches.length > 0 && (
        <ul className="command-list" role="listbox" aria-label="快捷命令">
          {matches.map((c) => (
            <li key={c.name}><button type="button" role="option" aria-selected={false} onClick={() => { setText(`${c.example}`); ref.current?.focus(); }}>
              <span className="strong">/{c.name}</span><span className="faint">{c.usage.replace(`/${c.name}`, '').trim()}</span><span className="tiny faint">例：{c.example}</span>
            </button></li>
          ))}
        </ul>
      )}
      <textarea aria-label="对话消息" ref={ref} rows={1} autoFocus={autoFocus && !mobile} value={text} placeholder={placeholder ?? '问点什么，或让我帮你创建、修改…'}
        onChange={(e) => { setText(e.target.value); e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`; }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
      <div className="row between">
        <ModelChip value={model} onChange={onModel} feature="chat" />
        {busy && onStop
          ? <button className="btn btn-icon btn-sm" onClick={onStop} aria-label="停止回答" title="停止回答"><Square size={12} fill="currentColor" /></button>
          : <button className="btn btn-primary btn-icon btn-sm" onClick={send} disabled={!text.trim() || busy} aria-label="发送">{busy ? <Spinner /> : <ArrowUp />}</button>}
      </div>
    </div>
  );
}

/** A conversation with the assistant. Creates the conversation on the first message. */
export function Thread({ conversation, context, suggestions = [], onCreated, compact, onApplied, draft }: {
  conversation: Conversation | null; context: ChatContext; suggestions?: string[]; onCreated?: (c: Conversation) => void; compact?: boolean; onApplied?: (p: Proposal) => void; draft?: string | null;
}) {
  const ui = useUi();
  const [messages, setMessages] = useState<ChatMessage[]>(conversation?.messages ?? []);
  const [retryMessageId, setRetryMessageId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  // A reply still being written on the server (the page was left mid-answer): shown as waiting, picked up when saved.
  const [remote, setRemote] = useState(Boolean(conversation?.replying));
  const [remoteStages, setRemoteStages] = useState<Stage[]>(conversation?.progress ?? []);
  useEffect(() => {
    if (!remote || !convId.current) return;
    const id = convId.current;
    const timer = setInterval(async () => {
      try {
        const saved = await api<Conversation>(`/chat/conversations/${id}`);
        if (!mounted.current || convId.current !== id) return;
        if (!saved.replying) { setMessages(saved.messages); setRemote(false); setRemoteStages([]); void invalidate('/chat'); }
        else setRemoteStages(saved.progress ?? []);
      } catch { /* keep waiting; the next poll retries */ }
    }, 2000);
    return () => clearInterval(timer);
  }, [remote]);
  const [model, setModel] = useState<ModelRef | null>(null);
  const convId = useRef<string | null>(conversation?.id ?? null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = conversation?.id ?? null;
    if (id === convId.current) return;
    setMessages(conversation?.messages ?? []); convId.current = id; setRemote(Boolean(conversation?.replying)); setRemoteStages(conversation?.progress ?? []);
  }, [conversation]);
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' }); }, [messages.length, pending]);

  const stop = async () => {
    if (!convId.current) return;
    try { await api(`/chat/conversations/${convId.current}/cancel`, { body: {} }); }
    catch (e) { if (mounted.current) ui.error(e); }
  };

  const [editDraft, setEditDraft] = useState<string | null>(null);
  /** Takes back the latest question and reply, then asks it again or puts it back in the box to edit. */
  const retake = async (mode: 'regenerate' | 'edit') => {
    if (!convId.current) return;
    try {
      const { content } = await api<{ content: string }>(`/chat/conversations/${convId.current}/last-turn`, { method: 'DELETE' });
      if (!mounted.current) return;
      setMessages((list) => list.slice(0, -2));
      if (mode === 'regenerate') void send(content);
      else setEditDraft(content);
    } catch (e) { if (mounted.current) ui.error(e); }
  };

  const send = async (text: string, answers?: { messageId: string; values: Record<string, string> }) => {
    const existingUserIds = new Set(messages.filter((message) => message.role === 'user').map((message) => message.id));
    // Same limit as the server, checked before a new conversation is created, so a refused message does not leave an
    // empty 「新对话」 in the history.
    if (text.length > 8000) { ui.error(new Error(`消息最多 8000 个字（现在 ${text.length} 个），请分几次发送`)); return false; }
    setRetryMessageId(null);
    setBusy(true); setPending(text); setStages([]);
    try {
      if (!convId.current) {
        const created = await api<Conversation>('/chat/conversations', { body: { context } });
        convId.current = created.id;
        if (mounted.current) onCreated?.(created);
      }
      const r = await apiStream<{ user: ChatMessage; assistant: ChatMessage; failed?: boolean }>(`/chat/conversations/${convId.current}/messages`, { content: text, context, model, ...(answers ? { answers } : {}) }, (event, data) => {
        if ((event !== 'stage' && event !== 'lookup') || !mounted.current || typeof data?.label !== 'string') return;
        setStages((list) => list.at(-1)?.label === data.label ? list : [...list, { label: data.label, at: Date.now() }]);
      });
      if (mounted.current) setMessages((m) => [...m.map((x) => (answers && x.id === answers.messageId && x.ask ? { ...x, ask: { ...x.ask, answers: answers.values } } : x)), r.user, r.assistant]);
      if (mounted.current) setRetryMessageId(null);
      void invalidate('/chat');
      return true;
    } catch (e) {
      if (mounted.current) ui.error(e);
      if (mounted.current && convId.current) {
        try {
          const saved = await api<Conversation>(`/chat/conversations/${convId.current}`);
          const persisted = saved.messages.find((message) => message.role === 'user' && message.content === text && !existingUserIds.has(message.id));
          if (mounted.current) { setMessages(saved.messages); setRetryMessageId(persisted?.id ?? null); if (saved.replying) setRemote(true); }
          return Boolean(persisted);
        }
        catch { /* The composer retains the submitted text until service recovery. */ }
      }
      return false;
    } finally { if (mounted.current) { setBusy(false); setPending(null); setStages([]); } }
  };

  return (
    <div className={`thread${compact ? ' compact' : ''}`}>
      <div className="thread-scroll" ref={scroller}>
        {!messages.length && !pending && (
          <div className="thread-empty">
            <div className="kind-icon tone-accent" style={{ width: 40, height: 40 }}><Sparkles size={20} /></div>
            <p className="muted small">我可以回答关于地图和知识的问题，帮你派出斥候、修改流程的步骤和设置、整理地图。所有修改都会先给你过目，确认后才生效。</p>
            <div className="col gap-6" style={{ width: '100%' }}>
              {suggestions.map((s) => <button key={s} className="suggestion" onClick={() => send(s)} disabled={busy}>{s}</button>)}
            </div>
          </div>
        )}
        {messages.map((m, i) => <MessageView key={m.id} message={m} question={i > 0 && messages[i - 1].role === 'user' ? messages[i - 1].content : undefined} onApplied={onApplied} busy={busy || remote} onFollowup={i === messages.length - 1 ? (text) => void send(text) : undefined} onRetry={m.role === 'user' && m.id === retryMessageId && i === messages.length - 1 ? () => void send(m.content) : undefined} onErrorRetry={m.role === 'assistant' && i === messages.length - 1 && i > 0 && messages[i - 1].role === 'user' ? () => void send(messages[i - 1].content) : undefined} latest={i === messages.length - 1} onRetake={retake} onAnswer={(text, values, messageId) => void send(text, { messageId, values })} onChange={(u) => setMessages((list) => list.map((x) => (x.id === u.id ? mergeProposalUpdate(x, u) : x)))} />)}
        {remote && !pending && (
          <div className="msg msg-assistant"><div className="avatar"><Sparkles size={14} /></div><div>{remoteStages.length ? <StageList stages={remoteStages} /> : <div className="typing"><span /><span /><span /></div>}<div className="tiny faint" style={{ marginTop: 4 }}>回答仍在生成，离开页面也会继续，完成后会自动显示</div></div></div>
        )}
        {pending && (
          <>
            <div className="msg msg-user"><div className="bubble">{pending}</div></div>
            <div className="msg msg-assistant"><div className="avatar"><Sparkles size={14} /></div><div>{stages.length ? <StageList stages={stages} /> : <><div className="typing"><span /><span /><span /></div><DecisionHint text={pending} /></>}</div></div>
          </>
        )}
      </div>
      <Composer onSend={send} onStop={stop} busy={busy || remote} model={model} onModel={setModel} autoFocus draft={editDraft ?? draft} draftKey={conversation?.id ? `chat:${conversation.id}` : `chat:new:${context.mapId ?? context.workflowId ?? 'home'}`} />
    </div>
  );
}
