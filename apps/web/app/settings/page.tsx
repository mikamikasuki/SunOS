'use client';
import { Activity, CandlestickChart, Cpu, ExternalLink, HardDrive, KeyRound, Layers, Monitor, Moon, Palette, Plus, Server, ShieldCheck, Sun, Target, Trash2, User, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { LocationBadge, ModelSelect, useProviders } from '@/components/model-picker';
import { useTheme } from '@/components/shell/shell';
import { skins } from '@/lib/theme';
import { Dialog } from '@/components/ui/dialog';
import { Field, Spinner, Switch } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, ApiError, invalidate, useApi } from '@/lib/api';
import { money, timeAgo, tokens } from '@/lib/format';
import type { ModelRef, ModelSettings, Provider } from '@/lib/types';
import { InvestSettingsSection } from '@/features/invest/settings';
import { ExploreSettingsSection } from '@/features/maps/settings';
import { BackupSection } from '@/features/settings/backup';

const sections = [
  { id: 'profile', label: '个人资料', icon: User },
  { id: 'thinking', label: '思维模式', icon: Target },
  { id: 'models', label: '默认模型', icon: Cpu },
  { id: 'providers', label: '模型服务', icon: Server },
  { id: 'usage', label: '用量', icon: Activity },
  { id: 'explore', label: '探图板块', icon: Layers },
  { id: 'invest', label: '投资数据', icon: CandlestickChart },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'backup', label: '数据备份', icon: HardDrive },
] as const;

const kindLabels: Record<Provider['kind'], string> = { ollama: 'Ollama', openai_compatible: 'OpenAI 兼容', anthropic: 'Anthropic API', claude_cli: 'Claude Code CLI', codex_cli: 'Codex CLI' };

type ProfileFields = { name: string; about: string };
type ProfileInspection = { exists: boolean; value: unknown; raw?: string | null; version?: string | null; invalidFields?: string[] };
const profileDraftKey = 'sunos.profile-draft.v1';
const profileSaveUncertainKey = 'sunos.profile-save-uncertain.v1';
const profileSaveUncertainEvent = 'sunos-profile-save-uncertain';
const profileRepairOutcomePrefix = 'sunos.profile-repair-outcome.v1.';
const profileRepairOutcomeEvent = 'sunos-profile-repair-outcome';
const healthRepairOutcomePrefix = 'sunos.health-repair-outcome.v1.';
const healthRepairOutcomeEvent = 'sunos-health-repair-outcome';
type ProfileRepairOutcome = { id: string; label: string; status: 'pending' | 'saved' | 'failed' | 'uncertain' };
function publishProfileRepairOutcome(outcome: ProfileRepairOutcome, prefix = profileRepairOutcomePrefix, event = profileRepairOutcomeEvent) {
  try { sessionStorage.setItem(prefix + outcome.id, JSON.stringify(outcome)); } catch { /* An open page can still receive the event. */ }
  window.dispatchEvent(new CustomEvent(event, { detail: outcome }));
}
function readProfileRepairOutcomes(prefix = profileRepairOutcomePrefix): ProfileRepairOutcome[] {
  const outcomes: ProfileRepairOutcome[] = [];
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const item: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
        if (item && typeof item === 'object' && 'id' in item && typeof item.id === 'string' && key === prefix + item.id && 'label' in item && typeof item.label === 'string' && 'status' in item && ['pending', 'saved', 'failed', 'uncertain'].includes(String(item.status))) outcomes.push(item as ProfileRepairOutcome);
      } catch { /* Keep unrecognized entries intact. */ }
    }
  } catch { /* Storage may be unavailable. */ }
  return outcomes;
}
function startProfileRepair(label: string, prefix = profileRepairOutcomePrefix, event = profileRepairOutcomeEvent): ProfileRepairOutcome {
  const outcome: ProfileRepairOutcome = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, label, status: 'pending' };
  publishProfileRepairOutcome(outcome, prefix, event);
  return outcome;
}
function isProfileFields(value: unknown): value is ProfileFields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as ProfileFields).name === 'string' && typeof (value as ProfileFields).about === 'string';
}
function isEditableProfile(value: unknown): value is { name?: string; about?: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const profile = value as { name?: unknown; about?: unknown };
  return (profile.name === undefined || typeof profile.name === 'string') && (profile.about === undefined || typeof profile.about === 'string');
}

// Repair drafts are separate from the ordinary profile draft and retain their original
// server version, so a recovered draft cannot silently replace a newer profile.
function useProfileRepairDraft<T>(key: string, initial: T, version: string, valid: (value: unknown) => value is T) {
  const [value, setValue] = useState(initial);
  const [expected, setExpected] = useState(version);
  const [loaded, setLoaded] = useState(false);
  const [warning, setWarning] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const stored = useRef<string | null>(null);
  const blocked = useRef(false);
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(key);
      stored.current = raw;
      if (raw !== null) {
        const draft: unknown = JSON.parse(raw);
        if (!draft || typeof draft !== 'object' || !('value' in draft) || !('expected' in draft) || typeof draft.expected !== 'string' || !valid(draft.value)) throw new Error('Invalid repair draft');
        setValue(draft.value); setExpected(draft.expected);
      }
    } catch { blocked.current = true; setUnreadable(true); setWarning(true); }
    setLoaded(true);
  // This component has a stable key and validator for its lifetime.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const persist = (next: T, base: string) => {
    if (blocked.current) { setWarning(true); return; }
    try {
      const current = sessionStorage.getItem(key);
      if (current !== stored.current) { blocked.current = true; setUnreadable(true); setWarning(true); return; }
      const raw = JSON.stringify({ value: next, expected: base });
      sessionStorage.setItem(key, raw); stored.current = raw; setWarning(false);
    } catch { setWarning(true); }
  };
  const edit = (next: T) => { setValue(next); persist(next, expected); };
  const rebase = (next: string) => { setExpected(next); persist(value, next); };
  const clear = () => {
    try {
      if (sessionStorage.getItem(key) !== stored.current) { blocked.current = true; setUnreadable(true); setWarning(true); return false; }
      sessionStorage.removeItem(key); stored.current = null; blocked.current = false; setUnreadable(false); setWarning(false); return true;
    } catch { setWarning(true); return false; }
  };
  const discardUnreadable = () => { if (clear()) persist(value, expected); };
  return { value, expected, loaded, warning, unreadable, edit, rebase, clear, discardUnreadable };
}
const isString = (value: unknown): value is string => typeof value === 'string';

function RepairProfileField({ field, version, onSaved }: { field: 'name' | 'about'; version: string; onSaved: (value: ProfileInspection) => Promise<unknown> }) {
  const ui = useUi();
  const draft = useProfileRepairDraft(`sunos.profile-repair-field.${field}.v1`, '', version, isString);
  const { value: replacement, expected } = draft;
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef(false);
  const label = field === 'name' ? '称呼' : '关于我';
  const save = async () => {
    if (pending.current || !confirmed || expected !== version) return;
    pending.current = true; setSaving(true); setUncertain(false);
    const outcome = startProfileRepair(label);
    let saved: ProfileInspection;
    try {
      saved = await api<ProfileInspection>('/settings/profile/repair-field', { method: 'PATCH', body: { version: expected, field, value: replacement } });
    } catch (e) {
      const uncertainResult = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
      publishProfileRepairOutcome({ ...outcome, status: uncertainResult ? 'uncertain' : 'failed' });
      if (uncertainResult) setUncertain(true);
      ui.error(e); pending.current = false; setSaving(false); return;
    }
    publishProfileRepairOutcome({ ...outcome, status: 'saved' });
    draft.clear();
    try { await onSaved(saved); void invalidate('/dashboard').catch(() => {}); ui.toast(`${label}已修复`, 'success'); }
    catch { setUncertain(true); }
    finally { pending.current = false; setSaving(false); }
  };
  return <div className="col gap-8">
    <div>{label}的原值类型无法编辑。替换后原值会保存在个人资料中，其他字段也会保留。</div>
    <Field label={`新的${label}`}>{field === 'name'
      ? <input className="input" maxLength={40} disabled={saving || !draft.loaded} value={replacement} onChange={(e) => draft.edit(e.target.value)} />
      : <textarea className="textarea" rows={4} maxLength={2000} disabled={saving || !draft.loaded} value={replacement} onChange={(e) => draft.edit(e.target.value)} />}</Field>
    {expected !== version && <div role="alert">资料已变化，请重新查看上方原始资料。<button type="button" className="btn btn-sm" disabled={saving} onClick={() => { draft.rebase(version); setConfirmed(false); }}>以最新资料为基准</button></div>}
    {draft.warning && <div role="alert">修复草稿无法安全暂存；离开页面可能丢失输入。{draft.unreadable && <button type="button" className="btn btn-sm" onClick={draft.discardUnreadable}>丢弃此标签页的旧修复草稿</button>}</div>}
    {uncertain && <div role="alert">修复结果未能确认，请重新读取资料后核对；输入的内容仍在这里。</div>}
    <label><input type="checkbox" disabled={saving} checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> 我已查看原值，确认替换此字段</label>
    <div><button type="button" className="btn btn-sm" disabled={!draft.loaded || !confirmed || saving || expected !== version} onClick={save}>{saving ? '保存中…' : `替换${label}`}</button></div>
  </div>;
}

function RepairProfileShape({ version, onSaved }: { version: string; onSaved: (value: ProfileInspection) => Promise<unknown> }) {
  const ui = useUi();
  const draft = useProfileRepairDraft<ProfileFields>('sunos.profile-repair-shape.v1', { name: '', about: '' }, version, isProfileFields);
  const { value, expected } = draft;
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef(false);
  const save = async () => {
    if (pending.current || !confirmed || expected !== version) return;
    pending.current = true; setSaving(true); setUncertain(false);
    const outcome = startProfileRepair('个人资料');
    let saved: ProfileInspection;
    try {
      saved = await api<ProfileInspection>('/settings/profile/repair-shape', { method: 'PATCH', body: { version: expected, value } });
    } catch (e) {
      const uncertainResult = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
      publishProfileRepairOutcome({ ...outcome, status: uncertainResult ? 'uncertain' : 'failed' });
      if (uncertainResult) setUncertain(true);
      ui.error(e); pending.current = false; setSaving(false); return;
    }
    publishProfileRepairOutcome({ ...outcome, status: 'saved' });
    draft.clear();
    try {
      await onSaved(saved);
      void invalidate('/dashboard').catch(() => {});
      ui.toast('个人资料已恢复编辑', 'success');
    } catch { setUncertain(true); }
    finally { pending.current = false; setSaving(false); }
  };
  return <div className="col gap-8">
    <div>可以填写新的个人资料以恢复编辑。原始值会保存在资料的 _sunosLegacyProfileOriginal 字段中，并随应用备份保留。</div>
    <Field label="新的称呼"><input className="input" maxLength={40} disabled={saving || !draft.loaded} value={value.name} onChange={(e) => draft.edit({ ...value, name: e.target.value })} /></Field>
    <Field label="新的关于我"><textarea className="textarea" rows={4} maxLength={2000} disabled={saving || !draft.loaded} value={value.about} onChange={(e) => draft.edit({ ...value, about: e.target.value })} /></Field>
    {expected !== version && <div role="alert">资料已变化，请重新查看上方原始资料。<button type="button" className="btn btn-sm" disabled={saving} onClick={() => { draft.rebase(version); setConfirmed(false); }}>以最新资料为基准</button></div>}
    {draft.warning && <div role="alert">修复草稿无法安全暂存；离开页面可能丢失输入。{draft.unreadable && <button type="button" className="btn btn-sm" onClick={draft.discardUnreadable}>丢弃此标签页的旧修复草稿</button>}</div>}
    {uncertain && <div role="alert">修复结果未能确认，请重新读取资料后核对；输入的内容仍在这里。</div>}
    <label><input type="checkbox" disabled={saving} checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> 我已查看原值，确认创建可编辑资料</label>
    <div><button type="button" className="btn btn-sm" disabled={!draft.loaded || !confirmed || saving || expected !== version} onClick={save}>{saving ? '保存中…' : '恢复编辑'}</button></div>
  </div>;
}

function Profile() {
  const ui = useUi();
  const { data, error, mutate } = useApi<ProfileInspection>('/settings/profile/inspection');
  const [form, setForm] = useState({ name: '', about: '' });
  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{ name: string; about: string } | null>(null);
  const [draftWarning, setDraftWarning] = useState(false);
  const [invalidDraft, setInvalidDraft] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const [saveUncertain, setSaveUncertain] = useState(false);
  const [repairOutcomes, setRepairOutcomes] = useState<ProfileRepairOutcome[]>([]);
  const base = useRef({ name: '', about: '' });
  const latest = useRef(base.current);
  const revision = useRef(0);
  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  const initialized = useRef(false);
  const storedDraft = useRef<string | null>(null);
  const draftUnreadable = useRef(false);
  const invalidDraftRaw = useRef<string | null>(null);
  const mounted = useRef(false);
  const profileAvailable = ready && !!data && (!data.exists || isEditableProfile(data.value));
  const storeDraft = (value: ProfileFields, expected: ProfileFields) => {
    if (draftUnreadable.current) { setDraftWarning(true); return; }
    try {
      const serialized = JSON.stringify({ value, expected });
      sessionStorage.setItem(profileDraftKey, serialized);
      storedDraft.current = serialized;
      setDraftWarning(false);
    } catch { setDraftWarning(true); }
  };
  useEffect(() => {
    mounted.current = true;
    setRepairOutcomes(readProfileRepairOutcomes());
    const noticeRepairOutcome = (event: Event) => {
      const outcome = (event as CustomEvent<ProfileRepairOutcome>).detail;
      setRepairOutcomes((previous) => [...previous.filter((item) => item.id !== outcome.id), outcome]);
      if (outcome.status !== 'pending') void invalidate('/settings/profile/inspection', '/settings/profile', '/dashboard').catch(() => {});
    };
    window.addEventListener(profileRepairOutcomeEvent, noticeRepairOutcome);
    const noticeUncertainSave = () => {
      setSaveUncertain(true);
      try { sessionStorage.removeItem(profileSaveUncertainKey); } catch { /* The visible notice still remains. */ }
      void invalidate('/settings/profile', '/dashboard').catch(() => {});
    };
    window.addEventListener(profileSaveUncertainEvent, noticeUncertainSave);
    try {
      if (sessionStorage.getItem(profileSaveUncertainKey) === '1') noticeUncertainSave();
    } catch { /* A live event can still notify an open settings page. */ }
    const warn = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !savingRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => { mounted.current = false; window.removeEventListener('beforeunload', warn); window.removeEventListener(profileSaveUncertainEvent, noticeUncertainSave); window.removeEventListener(profileRepairOutcomeEvent, noticeRepairOutcome); };
  }, []);
  useEffect(() => {
    if (!data) return;
    const value = data.exists ? data.value : {};
    if (!isEditableProfile(value)) { setReady(false); return; }
    const next = { name: value.name ?? '', about: value.about ?? '' };
    if (dirtyRef.current || savingRef.current) {
      setReady(true);
      if (!savingRef.current && (next.name !== base.current.name || next.about !== base.current.about)) setConflict(next);
      return;
    }
    if (!initialized.current) {
      initialized.current = true;
      try {
        const raw = sessionStorage.getItem(profileDraftKey);
        if (raw !== null) {
          let draft: unknown;
          try {
            draft = JSON.parse(raw);
            if (!draft || typeof draft !== 'object' || !('value' in draft) || !('expected' in draft) || !isProfileFields(draft.value) || !isProfileFields(draft.expected)) throw new Error('Invalid profile draft');
          } catch {
            invalidDraftRaw.current = raw; draftUnreadable.current = true; setInvalidDraft(true); setDraftWarning(true);
            base.current = next; latest.current = next; setForm(next); setReady(true);
            return;
          }
          if (!draft || typeof draft !== 'object' || !('value' in draft) || !('expected' in draft) || !isProfileFields(draft.value) || !isProfileFields(draft.expected)) return;
          storedDraft.current = raw; base.current = draft.expected; latest.current = draft.value;
          dirtyRef.current = true; setForm(draft.value); setDirty(true); setReady(true); setRecovered(true);
          if (next.name !== draft.expected.name || next.about !== draft.expected.about) setConflict(next);
          return;
        }
      } catch { draftUnreadable.current = true; setDraftWarning(true); }
    }
    base.current = next; latest.current = next; setForm(next); setReady(true);
  }, [data]);
  const edit = (key: 'name' | 'about', value: string) => {
    const next = { ...latest.current, [key]: value };
    latest.current = next; revision.current++; dirtyRef.current = true; setForm(next); setDirty(true); storeDraft(next, base.current);
  };
  const discardInvalidDraft = () => {
    try {
      // Do not discard a different draft that appeared after the failed read.
      if (sessionStorage.getItem(profileDraftKey) !== invalidDraftRaw.current) { setDraftWarning(true); return; }
      sessionStorage.removeItem(profileDraftKey);
      invalidDraftRaw.current = null; draftUnreadable.current = false; setInvalidDraft(false); setDraftWarning(false);
      if (dirtyRef.current) storeDraft(latest.current, base.current);
    } catch { setDraftWarning(true); }
  };
  const save = async () => {
    if (!profileAvailable || !dirtyRef.current || savingRef.current) return;
    const sent = latest.current; const sentRevision = revision.current; const sentDraft = storedDraft.current;
    savingRef.current = true; setSaving(true); setSaveUncertain(false);
    let saveConfirmed = false;
    try {
      const saved = await api<{ name: string; about: string }>('/settings/profile', { method: 'PATCH', body: { expected: base.current, value: sent } });
      saveConfirmed = true;
      if (!mounted.current) {
        // A new page can already be using the same tab's draft. Leave it intact.
        void invalidate('/settings/profile', '/dashboard').catch(() => {});
        return;
      }
      setConflict(null);
      base.current = { name: saved.name, about: saved.about };
      if (revision.current === sentRevision) {
        latest.current = base.current; dirtyRef.current = false; setForm(base.current); setDirty(false); setRecovered(false);
        try {
          if (sentDraft !== null && sessionStorage.getItem(profileDraftKey) === sentDraft) sessionStorage.removeItem(profileDraftKey);
          storedDraft.current = null;
        } catch { setDraftWarning(true); }
      } else {
        // A later page instance may already own a newer draft after navigation.
        try {
          if (sessionStorage.getItem(profileDraftKey) === storedDraft.current) storeDraft(latest.current, base.current);
        } catch { setDraftWarning(true); }
      }
      await mutate({ exists: true, value: saved }, { revalidate: false });
      await invalidate('/dashboard'); ui.toast(dirtyRef.current ? '已保存提交的内容，后续修改尚未保存' : '已保存', 'success');
    } catch (e) {
      if (!mounted.current) {
        if (saveConfirmed) { void invalidate('/settings/profile', '/dashboard').catch(() => {}); return; }
        // The request may have committed even if its response was lost.
        try { sessionStorage.setItem(profileSaveUncertainKey, '1'); } catch { /* Notify a mounted page if storage is unavailable. */ }
        window.dispatchEvent(new Event(profileSaveUncertainEvent));
        void invalidate('/settings/profile', '/dashboard').catch(() => {});
        return;
      }
      ui.error(e);
      if (!saveConfirmed && e instanceof ApiError && e.status === 0) {
        setSaveUncertain(true);
        void invalidate('/settings/profile', '/dashboard').catch(() => {});
      }
      if (e instanceof ApiError && e.code === 'PROFILE_CHANGED') {
        try {
          const inspection = await api<ProfileInspection>('/settings/profile/inspection');
          const current = inspection.exists ? inspection.value as { name?: unknown; about?: unknown } | null : {};
          if (current && typeof current === 'object' && !Array.isArray(current) && (current.name === undefined || typeof current.name === 'string') && (current.about === undefined || typeof current.about === 'string')) {
            setConflict({ name: (current.name ?? '') as string, about: (current.about ?? '') as string });
          }
        } catch { /* Keep the draft; the conflict can be retried. */ }
      }
    }
    finally { savingRef.current = false; if (mounted.current) setSaving(false); }
  };
  return (
    <section className="settings-section">
      <h2>个人资料</h2>
      <p>「关于我」会作为背景信息提供给 AI，让生成的规划更贴合你。保存的资料存于本机数据库，未保存的草稿暂存于当前浏览器标签页。</p>
      <div className="card card-pad col gap-16">
        {error && <div role="alert" className="col gap-8"><div>读取个人资料失败，已有草稿仍保留。</div><div><button type="button" className="btn btn-sm" onClick={() => { void mutate().catch(() => {}); }}>重试读取</button></div></div>}
        {repairOutcomes.map((outcome) => <div key={outcome.id} role={outcome.status === 'saved' ? 'status' : 'alert'} className="col gap-8">
          <div>{outcome.label}修复{outcome.status === 'pending' ? '请求尚未收到结果；可能仍在处理，请重新读取资料核对。' : outcome.status === 'saved' ? '已收到保存确认，请重新读取资料核对。' : outcome.status === 'failed' ? '未完成，请重新读取资料并检查草稿。' : '结果未能确认，可能已保存，请重新读取资料并检查草稿。'}</div>
          <div><button type="button" className="btn btn-sm" onClick={() => { void mutate().catch(() => {}); }}>重新读取资料</button> <button type="button" className="btn btn-sm" onClick={() => { try { sessionStorage.removeItem(profileRepairOutcomePrefix + outcome.id); } catch { /* The notice is dismissed for this page only. */ } setRepairOutcomes((items) => items.filter((item) => item.id !== outcome.id)); }}>知道了</button></div>
        </div>)}
        {saveUncertain && <div role="alert" className="col gap-8"><div>上次保存未收到确认，可能已保存。请检查草稿并核对最新资料后再保存。</div><div><button type="button" className="btn btn-sm" onClick={() => { void mutate().catch(() => {}); }}>重新读取资料</button> <button type="button" className="btn btn-sm" onClick={() => setSaveUncertain(false)}>知道了</button></div></div>}
        {!ready && !error && !data && <div className="tiny faint">正在读取资料。</div>}
        {data?.exists && !isEditableProfile(data.value) && <div role="alert" className="col gap-8">
          <div>历史个人资料格式无法直接编辑。原始资料未改变；已有草稿仍保留。</div>
          <details><summary>查看原始资料</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{data.raw ?? JSON.stringify(data.value, null, 2)}</pre>{!data.raw && <div>当前服务未提供原始文本；数字可能有精度损失。</div>}</details>
          {data.version && data.value !== null && typeof data.value === 'object' && !Array.isArray(data.value) && (['name', 'about'] as const).map((field) => {
            const value = (data.value as Record<string, unknown>)[field];
            return value !== undefined && typeof value !== 'string' ? <RepairProfileField key={field} field={field} version={data.version!} onSaved={(saved) => mutate(saved, { revalidate: true })} /> : null;
          })}
          {data.version && (!data.value || typeof data.value !== 'object' || Array.isArray(data.value)) && <RepairProfileShape version={data.version} onSaved={(saved) => mutate(saved, { revalidate: true })} />}
          <div><button type="button" className="btn btn-sm" onClick={() => { void mutate().catch(() => {}); }}>重新读取资料</button></div>
        </div>}
        {data?.exists && isEditableProfile(data.value) && ('_sunosLegacyProfileOriginal' in data.value || '_sunosLegacyProfileFieldRepairs' in data.value) && <details><summary>查看包含历史原值的完整资料</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{data.raw ?? JSON.stringify(data.value, null, 2)}</pre>{!data.raw && <div>当前服务未提供原始文本；数字可能有精度损失。</div>}</details>}
        {recovered && <div role="status">已恢复此标签页中未保存的个人资料草稿。</div>}
        {draftWarning && <div role="alert">无法读取或暂存草稿；离开页面可能丢失未保存内容。</div>}
        {invalidDraft && <div className="col gap-8"><div>此标签页中有格式无法识别的旧草稿。丢弃它后，当前编辑内容才能暂存。</div><div><button type="button" className="btn btn-sm" onClick={discardInvalidDraft}>丢弃无法识别的草稿</button></div></div>}
        <Field label="称呼"><input className="input" style={{ maxWidth: 280 }} value={form.name} disabled={!profileAvailable} onChange={(e) => edit('name', e.target.value)} placeholder="首页问候时使用" /></Field>
        <Field label="关于我" help="例如：28 岁，后端工程师，正在准备转向 AI 方向；每天通勤 1 小时；想改善睡眠。">
          <textarea className="textarea" rows={5} value={form.about} disabled={!profileAvailable} onChange={(e) => edit('about', e.target.value)} />
        </Field>
        {conflict && <div role="alert" className="col gap-8">
          <div>资料已在其他地方修改。下面是最新保存的内容；上方草稿仍保留。</div>
          <div>称呼：{conflict.name || '（空）'}</div>
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>关于我：{conflict.about || '（空）'}</div>
          <div><button type="button" className="btn btn-sm" onClick={() => { base.current = conflict; storeDraft(latest.current, conflict); setConflict(null); }}>以最新资料为基准继续编辑</button></div>
        </div>}
        <div className="row end"><button className="btn btn-primary" disabled={!profileAvailable || !dirty || saving} onClick={save}>{saving ? '保存中…' : '保存'}</button></div>
      </div>
      <HealthProfileRecovery />
    </section>
  );
}

/** Facts saved from conversations via 「记住这些？」; they reach chat and planning as part of the profile. */
function RememberedFacts() {
  const ui = useUi();
  const { data, mutate } = useApi<{ facts: { id: string; text: string; at: string }[] }>('/settings/memory');
  if (!data?.facts.length) return <p className="small faint">对话里确认「记住」的事实会出现在这里，例如过敏、所在城市、预算。</p>;
  return (
    <ul className="memory-list">
      {data.facts.map((f) => (
        <li key={f.id}><span>{f.text}</span><span className="tiny faint" style={{ flex: 'none' }}>{f.at.slice(0, 10)}</span>
          <button className="btn btn-ghost btn-sm" aria-label={`删除：${f.text}`} onClick={async () => {
            // A fact can only be learned again from a conversation, so deleting one asks first.
            if (!(await ui.confirm({ title: '删除这条记忆？', message: `「${f.text}」\n之后的对话和规划不会再用到它。`, danger: true, confirmLabel: '删除' }))) return;
            try { await mutate(await api(`/settings/memory/${f.id}`, { method: 'DELETE' }), { revalidate: false }); } catch (e) { ui.error(e); }
          }}>删除</button>
        </li>
      ))}
    </ul>
  );
}

function HealthProfileRecovery() {
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const [expected, setExpected] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [field, setField] = useState('');
  const [fieldExpected, setFieldExpected] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<ProfileRepairOutcome[]>([]);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState(false);
  const pending = useRef(false);
  const readingRef = useRef(false);
  const readAgain = useRef(false);
  const { data, mutate } = useApi<ProfileInspection>(open ? '/health/profile/inspection' : null, { revalidateOnMount: false, revalidateOnFocus: false, revalidateIfStale: false });
  const readProfile = async (): Promise<void> => {
    if (pending.current) return;
    if (readingRef.current) { readAgain.current = true; return; }
    readAgain.current = false;
    readingRef.current = true; setReading(true); setReadError(false); setConfirmed(false); setFieldExpected(null);
    try {
      const fresh = await api<ProfileInspection>('/health/profile/inspection');
      await mutate(fresh, { revalidate: false });
    } catch { setReadError(true); }
    finally {
      readingRef.current = false;
      if (readAgain.current && !pending.current) void readProfile();
      else setReading(false);
    }
  };
  useEffect(() => {
    if (open) void readProfile();
  // Read after opening and again when an in-flight repair finishes, including
  // when its original component has already unmounted.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, outcomes, saving]);
  useEffect(() => {
    setOutcomes(readProfileRepairOutcomes(healthRepairOutcomePrefix));
    const notice = (event: Event) => {
      const outcome = (event as CustomEvent<ProfileRepairOutcome>).detail;
      setOutcomes((previous) => [...previous.filter((item) => item.id !== outcome.id), outcome]);
      if (outcome.status !== 'pending') void invalidate('/health').catch(() => {});
    };
    window.addEventListener(healthRepairOutcomeEvent, notice);
    return () => window.removeEventListener(healthRepairOutcomeEvent, notice);
  }, []);
  const nonObject = data?.exists && (data.value === null || typeof data.value !== 'object' || Array.isArray(data.value));
  const legacy = data?.exists && data.value !== null && typeof data.value === 'object' && !Array.isArray(data.value) && ('_sunosLegacyHealthProfileOriginal' in data.value || '_sunosLegacyHealthFieldRepairs' in data.value);
  const invalidFields = data?.invalidFields ?? [];
  const fieldLabels: Record<string, string> = { sex: '性别', birthYear: '出生年份', heightCm: '身高', weightKg: '体重', activityLevel: '活动水平', goal: '目标', targetWeightKg: '目标体重', conditions: '健康状况', diet: '饮食偏好', overrides: '指标目标设置', goals: '健康目标列表' };
  const repair = async () => {
    if (pending.current || readingRef.current || readError || !confirmed || !expected || expected !== data?.version) return;
    pending.current = true; setSaving(true); setUncertain(false);
    const outcome = startProfileRepair('健康档案', healthRepairOutcomePrefix, healthRepairOutcomeEvent);
    let saved: ProfileInspection;
    try {
      saved = await api<ProfileInspection>('/health/profile/repair-shape', { method: 'PATCH', body: { version: expected } });
    } catch (e) {
      const uncertainResult = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
      publishProfileRepairOutcome({ ...outcome, status: uncertainResult ? 'uncertain' : 'failed' }, healthRepairOutcomePrefix, healthRepairOutcomeEvent);
      if (uncertainResult) setUncertain(true);
      ui.error(e); pending.current = false; setSaving(false); return;
    }
    publishProfileRepairOutcome({ ...outcome, status: 'saved' }, healthRepairOutcomePrefix, healthRepairOutcomeEvent);
    try {
      await mutate(saved, { revalidate: false });
      void invalidate('/health').catch(() => {});
      setConfirmed(false); ui.toast('健康档案已恢复编辑', 'success');
    } catch { setReadError(true); }
    finally { pending.current = false; setSaving(false); }
  };
  const repairField = async () => {
    if (pending.current || readingRef.current || readError || !field || !invalidFields.includes(field) || !fieldExpected || fieldExpected !== data?.version) return;
    pending.current = true; setSaving(true); setUncertain(false);
    const outcome = startProfileRepair(`健康档案：${fieldLabels[field] ?? field}`, healthRepairOutcomePrefix, healthRepairOutcomeEvent);
    let saved: ProfileInspection;
    try {
      saved = await api<ProfileInspection>('/health/profile/repair-field', { method: 'PATCH', body: { version: fieldExpected, field } });
    } catch (e) {
      const uncertainResult = !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
      publishProfileRepairOutcome({ ...outcome, status: uncertainResult ? 'uncertain' : 'failed' }, healthRepairOutcomePrefix, healthRepairOutcomeEvent);
      if (uncertainResult) setUncertain(true);
      ui.error(e); pending.current = false; setSaving(false); return;
    }
    publishProfileRepairOutcome({ ...outcome, status: 'saved' }, healthRepairOutcomePrefix, healthRepairOutcomeEvent);
    try {
      await mutate(saved, { revalidate: false });
      void invalidate('/health').catch(() => {});
      setField(''); setFieldExpected(null); ui.toast('异常字段已移出当前档案，原值已保留', 'success');
    } catch { setReadError(true); }
    finally { pending.current = false; setSaving(false); }
  };
  return <div className="card card-pad col gap-8">
    <div className="strong">健康档案检查</div>
    {outcomes.map((outcome) => <div key={outcome.id} role={outcome.status === 'saved' ? 'status' : 'alert'} className="col gap-8">
      <div>{outcome.label}：{outcome.status === 'pending' ? '修复请求已提交，结果尚未确认。' : outcome.status === 'saved' ? '修复已保存，请重新读取档案。' : outcome.status === 'failed' ? '修复未成功，请重新读取档案后重试。' : '修复结果未能确认，请重新读取档案后核对。'}</div>
      <div><button type="button" className="btn btn-sm" disabled={saving || reading} onClick={() => { if (open) void readProfile(); else setOpen(true); }}>重新读取档案</button> <button type="button" className="btn btn-sm" onClick={() => { try { sessionStorage.removeItem(healthRepairOutcomePrefix + outcome.id); } catch { /* Dismiss for this page only. */ } setOutcomes((items) => items.filter((item) => item.id !== outcome.id)); }}>知道了</button></div>
    </div>)}
    {!open ? <div><button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>检查健康档案</button></div> : <>
      {readError && <div role="alert">无法重新读取健康档案，请重试。显示的内容可能不是最新的，暂不能修复。</div>}
      {(reading || (!data && !readError)) && <div>正在读取健康档案。</div>}
      {data && !data.exists && <div>还没有健康档案。</div>}
      {data?.exists && !nonObject && <div>健康档案是可读取的对象；其中具体字段仍可能需要检查。</div>}
      {nonObject && <div role="alert">健康档案格式无法编辑。可以保留原值并创建空档案，再到健康页面填写；创建空档案后会使用参考目标，直到填写资料。</div>}
      {(nonObject || legacy || invalidFields.length > 0) && <details><summary>查看完整健康档案</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{data?.raw ?? JSON.stringify(data?.value, null, 2)}</pre>{!data?.raw && <div>当前服务未提供原始文本；数字可能有精度损失。</div>}</details>}
      {nonObject && data?.version && <>
        <div>原值将保存在新档案的 _sunosLegacyHealthProfileOriginal 字段中。</div>
        <label><input type="checkbox" disabled={saving} checked={confirmed && expected === data.version} onChange={(e) => { setConfirmed(e.target.checked); setExpected(e.target.checked ? data.version ?? null : null); }} /> 我已查看原值，确认创建空健康档案</label>
        <div><button type="button" className="btn btn-sm" disabled={!confirmed || saving || reading || readError || expected !== data.version} onClick={repair}>{saving ? '保存中…' : '恢复编辑'}</button></div>
      </>}
      {!nonObject && invalidFields.length > 0 && data?.version && <div className="col gap-8">
        <div role="alert">部分字段不符合当前编辑格式。可以查看原值，将选定字段移出当前档案并保留在历史记录中，再到健康页面重新填写。移出后计算可能使用参考值；移出指标目标设置或健康目标列表会影响整个字段，请先查看完整内容。</div>
        <label>选择字段 <select className="select" value={field} disabled={saving} onChange={(e) => { setField(e.target.value); setFieldExpected(null); }}><option value="">请选择</option>{invalidFields.map((key) => <option key={key} value={key}>{fieldLabels[key] ?? key}</option>)}</select></label>
        {field && <label><input type="checkbox" disabled={saving} checked={fieldExpected === data.version} onChange={(e) => setFieldExpected(e.target.checked ? data.version ?? null : null)} /> 我已查看完整档案，确认移出该字段并保留原值</label>}
        <div><button type="button" className="btn btn-sm" disabled={!field || !invalidFields.includes(field) || fieldExpected !== data.version || saving || reading || readError} onClick={repairField}>{saving ? '保存中…' : '恢复字段编辑'}</button></div>
      </div>}
      {uncertain && <div role="alert">修复结果未能确认，请重新读取档案后核对。</div>}
      <div><button type="button" className="btn btn-sm" disabled={saving || reading} onClick={() => { setConfirmed(false); setFieldExpected(null); void readProfile(); }}>重新读取</button></div>
    </>}
  </div>;
}

const features = [
  { key: 'maps', label: '探图', help: '生成地图、展开节点、讲解与测验' },
  { key: 'workflows', label: '工作流', help: 'AI 节点未单独指定模型时使用' },
  { key: 'workflows.compose', label: 'AI 编排工作流', help: '把一句话需求变成工作流，建议使用更强的模型' },
  { key: 'journal', label: '日记', help: '营养估算和每日复盘' },
  { key: 'chat', label: '对话助手', help: '回答问题，提出创建斥候、修改流程等操作' },
  { key: 'chat.review', label: '独立审查', help: '核实决策回答里的说法、检查六条底线；换一个和写回答不同的模型，审查更独立。不选则用对话助手的模型' },
  { key: 'invest.analysis', label: '投资分析', help: '多角色深度分析与节点深入；只解释代码算出的数字' },
  { key: 'workflows.research', label: '联网研究', help: '斥候和「联网研究」步骤，需要能联网的模型' },
];

function Models() {
  const ui = useUi();
  const { data } = useApi<ModelSettings>('/settings/models');
  const [value, setValue] = useState<ModelSettings>({ default: null, features: {} });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const latest = useRef(value);
  const base = useRef<ModelSettings>({ default: null, features: {} });
  const changed = useRef(new Map<string | null, number>());
  const version = useRef(0);
  const savingRef = useRef(false);
  useEffect(() => { if (data && !changed.current.size) { base.current = data; latest.current = data; setValue(data); setDirty(false); } }, [data]);
  const update = (next: ModelSettings, key: string | null) => {
    latest.current = next; setValue(next); changed.current.set(key, ++version.current); setDirty(true);
  };
  const save = async () => {
    if (savingRef.current) return;
    const edits = new Map(changed.current);
    const patch: Partial<ModelSettings> = { features: {} };
    for (const key of edits.keys()) {
      if (key === null) patch.default = latest.current.default;
      else patch.features![key] = latest.current.features[key] ?? null;
    }
    const expected: Partial<ModelSettings> = { features: {} };
    for (const key of edits.keys()) {
      if (key === null) expected.default = base.current.default;
      else expected.features![key] = base.current.features[key] ?? null;
    }
    savingRef.current = true; setSaving(true);
    try {
      const saved = await api<ModelSettings>('/settings/models', { method: 'PATCH', body: { ...patch, expected } });
      base.current = saved;
      for (const [key, revision] of edits) if (changed.current.get(key) === revision) changed.current.delete(key);
      const next = { ...saved, features: { ...saved.features } };
      for (const key of changed.current.keys()) {
        if (key === null) next.default = latest.current.default;
        else next.features[key] = latest.current.features[key] ?? null;
      }
      latest.current = next; setValue(next); setDirty(changed.current.size > 0);
      await invalidate('/settings/models'); ui.toast('模型设置已保存', 'success');
    } catch (e) { ui.error(e); }
    finally { savingRef.current = false; setSaving(false); }
  };
  return (
    <section className="settings-section">
      <h2>默认模型</h2>
      <p>本地小模型与远程大模型可以自由选择；每个功能、每个工作流节点都可以单独指定。所选模型不可用时会直接报错，不会悄悄切换到其他模型。</p>
      <div className="card card-pad">
        <div className="feature-model">
          <div><div className="strong">全局默认</div><div className="tiny faint">未单独指定时使用</div></div>
          <ModelSelect value={value.default} allowDefault={false} labelContext="全局默认" onChange={(v) => update({ ...value, default: v }, null)} />
        </div>
        {features.map((f) => (
          <div key={f.key} className="feature-model">
            <div><div className="strong">{f.label}</div><div className="tiny faint">{f.help}</div></div>
            <ModelSelect value={value.features[f.key] ?? null} defaultLabel="跟随全局默认" labelContext={f.key === 'chat' ? '聊天' : f.label} onChange={(v) => update({ ...value, features: { ...value.features, [f.key]: v } }, f.key)} />
          </div>
        ))}
        <div className="row end" style={{ marginTop: 14 }}><button className="btn btn-primary" disabled={!dirty || saving} onClick={save}>{saving ? '保存中…' : '保存'}</button></div>
      </div>
    </section>
  );
}

function ProviderDialog({ provider, open, onClose }: { provider: Provider | null; open: boolean; onClose: () => void }) {
  const ui = useUi();
  const [form, setForm] = useState({ kind: 'openai_compatible' as Provider['kind'], name: '', location: 'remote' as 'local' | 'remote', baseUrl: '', apiKey: '', models: '' });
  const [clearApiKey, setClearApiKey] = useState(false);
  useEffect(() => {
    if (!open) return;
    setClearApiKey(false);
    setForm(provider
      ? { kind: provider.kind, name: provider.name, location: provider.location, baseUrl: provider.baseUrl ?? '', apiKey: '', models: provider.models.map((m) => m.id).join('\n') }
      : { kind: 'openai_compatible', name: '', location: 'remote', baseUrl: '', apiKey: '', models: '' });
  }, [open, provider]);
  const save = async () => {
    const body: Record<string, unknown> = { kind: form.kind, name: form.name || kindLabels[form.kind], location: form.location, baseUrl: form.baseUrl || null, models: form.models.split('\n').map((m) => m.trim()).filter(Boolean).map((id) => ({ id })) };
    if (clearApiKey) body.apiKey = '';
    else if (form.apiKey) body.apiKey = form.apiKey;
    try {
      if (provider) await api(`/providers/${provider.id}`, { method: 'PATCH', body });
      else await api('/providers', { body });
      await invalidate('/providers');
      onClose();
    } catch (e) { ui.error(e); }
  };
  const needsUrl = form.kind === 'openai_compatible' || form.kind === 'ollama';
  return (
    <Dialog open={open} onClose={onClose} title={provider ? `编辑 ${provider.name}` : '添加模型服务'} description="支持 Ollama、OpenAI 兼容接口、Anthropic API、Claude Code CLI 和本机 Codex CLI。"
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save}>保存</button></>}>
      {!provider && (
        <Field label="类型">
          <select className="select" value={form.kind} onChange={(e) => { const kind = e.target.value as Provider['kind']; setForm({ ...form, kind, location: kind === 'ollama' ? 'local' : form.location }); }}>
            {Object.entries(kindLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
      )}
      <div className="row gap-12">
        <div className="grow"><Field label="名称"><input className="input" value={form.name} placeholder={kindLabels[form.kind]} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field></div>
        <Field label="运行位置">
          <select className="select" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value as 'local' | 'remote' })}>
            <option value="local">本地</option><option value="remote">远程</option>
          </select>
        </Field>
      </div>
      {(needsUrl || form.kind === 'anthropic' || form.kind === 'claude_cli' || form.kind === 'codex_cli') && (
        <Field label={form.kind === 'claude_cli' ? 'claude 可执行文件路径（可空）' : form.kind === 'codex_cli' ? 'codex 可执行文件路径（可空）' : 'Base URL'} help={form.kind === 'openai_compatible' ? '例如 http://127.0.0.1:1234/v1 或 https://api.deepseek.com/v1' : form.kind === 'ollama' ? '默认 http://127.0.0.1:11434' : form.kind === 'anthropic' ? '可空，默认官方地址' : form.kind === 'codex_cli' ? '留空则使用 PATH 中已登录的 codex' : '留空则使用 PATH 中的 claude'}>
          <input className="input" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
        </Field>
      )}
      {(form.kind === 'openai_compatible' || form.kind === 'anthropic') && (
        <Field label="API Key" help={clearApiKey ? '保存后移除密钥，保留服务和模型配置。' : provider?.hasApiKey ? '已保存密钥。留空表示不修改。' : '密钥只保存在本机数据库，不会返回给浏览器。'}>
          <input className="input" type="password" autoComplete="off" value={form.apiKey} onChange={(e) => { setClearApiKey(false); setForm({ ...form, apiKey: e.target.value }); }} placeholder={clearApiKey ? '将移除已保存的密钥' : provider?.hasApiKey ? '••••••••' : ''} />
          {provider?.hasApiKey && <button type="button" className="btn" onClick={() => { setClearApiKey(!clearApiKey); setForm({ ...form, apiKey: '' }); }}>{clearApiKey ? '撤销移除' : '移除已保存的密钥'}</button>}
        </Field>
      )}
      <Field label="模型列表（每行一个，可空）" help={form.kind === 'ollama' ? 'Ollama 会自动发现本机已下载的模型' : '服务支持 /models 接口时会自动发现'}>
        <textarea className="textarea mono" rows={4} value={form.models} onChange={(e) => setForm({ ...form, models: e.target.value })} />
      </Field>
    </Dialog>
  );
}

function Providers() {
  const ui = useUi();
  const { data } = useProviders();
  const [editing, setEditing] = useState<Provider | null>(null);
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const toggle = async (p: Provider, enabled: boolean) => { try { await api(`/providers/${p.id}`, { method: 'PATCH', body: { enabled } }); await invalidate('/providers'); } catch (e) { ui.error(e); } };
  const test = async (p: Provider) => {
    let model = p.models[0]?.id;
    if (!model) {
      const found = await api<{ items: { id: string }[] }>(`/providers/${p.id}/models`).catch(() => ({ items: [] }));
      model = found.items[0]?.id;
    }
    if (!model) return ui.toast('没有可用的模型。Ollama 需要先 `ollama pull` 一个模型。', 'error');
    setTesting(p.id);
    try {
      const r = await api<{ text: string; durationMs: number; usage: { costUsd: number | null } }>(`/providers/${p.id}/test`, { body: { model, effort: p.kind === 'codex_cli' ? 'medium' : p.kind === 'claude_cli' || p.kind === 'anthropic' ? 'low' : null } });
      ui.toast(`✓ ${model}（${(r.durationMs / 1000).toFixed(1)}s${r.usage.costUsd ? `，${money(r.usage.costUsd)}` : ''}）：${r.text.slice(0, 60)}`, 'success');
    } catch (e) { ui.error(e); } finally { setTesting(null); }
  };
  const remove = async (p: Provider) => {
    if (!(await ui.confirm({ title: `删除「${p.name}」？`, message: '使用该服务的设置和工作流节点将无法运行。', danger: true, confirmLabel: '删除' }))) return;
    try { await api(`/providers/${p.id}`, { method: 'DELETE' }); await invalidate('/providers'); } catch (e) { ui.error(e); }
  };
  return (
    <section className="settings-section">
      <div className="row between"><h2>模型服务</h2><button className="btn btn-sm" onClick={() => { setEditing(null); setOpen(true); }}><Plus />添加服务</button></div>
      <p>本地/远程是用户配置的位置标签，系统不会验证服务实际位置。HTTP 请求会发送至配置的服务地址；CLI 由本机程序启动，数据去向由 CLI 的服务配置决定。请根据服务地址和提供商确认处理位置。</p>
      <div className="card">
        {data?.items.map((p) => (
          <div key={p.id} className="provider-row">
            <span className={`kind-icon ${p.location === 'local' ? 'tone-green' : 'tone-blue'}`} style={{ width: 34, height: 34 }}>{p.kind === 'claude_cli' || p.kind === 'codex_cli' ? <Zap size={17} /> : p.kind === 'anthropic' ? <KeyRound size={17} /> : <Server size={17} />}</span>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row gap-6"><span className="strong">{p.name}</span><LocationBadge location={p.location} /></div>
              <div className="tiny faint truncate">{kindLabels[p.kind]}{p.baseUrl ? ` · ${p.baseUrl}` : ''}{p.kind === 'anthropic' && !p.hasApiKey ? ' · 未配置 API Key' : ''}{p.models.length ? ` · ${p.models.length} 个模型` : ''}</div>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => test(p)} disabled={!p.enabled || testing === p.id}>{testing === p.id ? <Spinner /> : null}测试</button>
            <button className="btn btn-ghost btn-sm" onClick={() => { setEditing(p); setOpen(true); }}>编辑</button>
            <button className="btn btn-ghost btn-icon btn-sm btn-danger" onClick={() => remove(p)} aria-label="删除"><Trash2 /></button>
            <Switch checked={p.enabled} onChange={(v) => toggle(p, v)} label="启用" />
          </div>
        ))}
      </div>
      <ProviderDialog provider={editing} open={open} onClose={() => setOpen(false)} />
    </section>
  );
}

function Usage() {
  const { data, error } = useApi<{ summary: { calls: number; failed: number; input: number; output: number; cost: number | null; knownCost: number; unpricedCalls: number }; recent: any[]; accounting?: { pending: number; warning: string | null } }>('/usage');
  const s = data?.summary;
  return (
    <section className="settings-section">
      <h2>用量</h2>
      <p>最近 30 天所有 AI 调用的统计。费用按提供商返回值或公开价格估算。</p>
      {error && <p role="alert">用量暂时无法读取，请稍后重试。</p>}
      {data?.accounting && (data.accounting.warning || data.accounting.pending > 0) && <p role="status">{data.accounting.warning ?? '用量回执等待入账'}；{data.accounting.pending} 条等待入账，费用合计暂不完整。</p>}
      <div className="stat-grid" style={{ marginBottom: 14 }}>
        <div className="card stat"><div className="v">{s?.calls ?? '—'}</div><div className="k">调用次数</div></div>
        <div className="card stat"><div className="v">{s?.failed ?? '—'}</div><div className="k">失败</div></div>
        <div className="card stat"><div className="v">{s ? tokens(s.input + s.output) : '—'}</div><div className="k">Tokens</div></div>
        <div className="card stat"><div className="v">{money(s?.cost)}</div><div className="k">{s?.unpricedCalls ? `已知金额 ${money(s.knownCost)} · ${s.unpricedCalls} 次未报告费用` : '费用合计（来源见明细）'}</div></div>
      </div>
      <div className="card" style={{ overflowX: 'auto' }}>
        <table className="table">
          <thead><tr><th>时间</th><th>功能</th><th>模型</th><th>Tokens</th><th>耗时</th><th>费用</th><th>状态</th></tr></thead>
          <tbody>
            {data?.recent.map((r) => (
              <tr key={r.id}>
                <td className="faint">{timeAgo(r.createdAt)}</td><td>{r.feature}</td><td className="mono">{r.model}{r.effort ? ` · ${r.effort}` : ''}</td>
                <td>{r.inputTokens != null ? `${tokens(r.inputTokens)} / ${tokens(r.outputTokens)}` : '—'}</td><td>{r.durationMs ? `${(r.durationMs / 1000).toFixed(1)}s` : '—'}</td>
                <td>{money(r.costUsd)}<div className="tiny faint">{r.costSource === 'provider_reported' ? '提供商报告' : r.costSource === 'public_list_estimate' ? '公开价估算' : r.costSource === 'local' ? '本地用量' : '未记录/未知'}</div></td><td>{r.ok ? <span className="badge badge-green">成功</span> : <span className="badge badge-red" title={r.error}>失败</span>}</td>
              </tr>
            ))}
            {data && !data.recent.length && <tr><td colSpan={7} className="faint" style={{ textAlign: 'center', padding: 24 }}>还没有 AI 调用记录</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Thinking() {
  const ui = useUi();
  const { data, mutate } = useApi<{ mode: 'sunxue' | 'neutral'; framework?: { principles: { name: string; idea: string; apply: string }[]; loop: string; aims: string }; principles: { id: string; name: string; idea: string; apply: string; source: { kind: string; note: string; url: string } }[]; guardrails: string[] }>('/settings/thinking');
  const set = async (mode: 'sunxue' | 'neutral') => { try { await api('/settings/thinking', { method: 'PUT', body: { mode } }); await mutate(); ui.toast(mode === 'sunxue' ? '已使用孙学思维' : '已切换为普通思维', 'success'); } catch (e) { ui.error(e); } };
  return (
    <section className="settings-section">
      <h2>思维模式</h2>
      <p>决定 SunOS 里的 AI 用什么方式挖掘、分析和思考。孙学模式会作用于探图生成、知识点讲解、AI 教练、斥候研究、对话和流程中的 AI 步骤；单个流程步骤可以在「更多设置」里单独关闭。</p>
      <div className="row gap-12" style={{ marginBottom: 18 }}>
        <button className="card card-link mode-card" aria-pressed={data?.mode === 'sunxue'} onClick={() => set('sunxue')}>
          <Target size={18} /><div className="strong" style={{ marginTop: 8 }}>孙学（默认）</div><div className="tiny muted">现实主义、第一性原理、结构性思维、非对称竞争、长期复利、自我革命</div>
        </button>
        <button className="card card-link mode-card" aria-pressed={data?.mode === 'neutral'} onClick={() => set('neutral')}>
          <Cpu size={18} /><div className="strong" style={{ marginTop: 8 }}>普通</div><div className="tiny muted">不加特定思维框架的常规分析</div>
        </button>
      </div>
      {data?.framework && (
        <div className="card card-pad" style={{ marginBottom: 14 }}>
          <div className="label" style={{ marginBottom: 8 }}>你的孙学：八大思想原则（AI 推理时最先遵循）</div>
          {data.framework.principles.map((p, i) => (
            <div key={p.name} className="principle">
              <div className="row gap-8"><span className="b-idx">{i + 1}</span><span className="strong">{p.name}</span></div>
              <p className="small" style={{ marginTop: 4 }}>{p.idea}</p>
              <p className="tiny muted" style={{ marginTop: 2 }}>AI 会这样用：{p.apply}</p>
            </div>
          ))}
          <p className="small" style={{ marginTop: 10 }}><b>认知闭环：</b>{data.framework.loop}</p>
          <p className="small" style={{ marginTop: 6 }}><b>最高境界：</b>{data.framework.aims}</p>
        </div>
      )}
      <div className="label" style={{ margin: '4px 0 8px' }}>可以借用的具体做法</div>
      <div className="card">
        {data?.principles.map((p, i) => (
          <div key={p.id} className="principle">
            <div className="row gap-8"><span className="b-idx">{i + 1}</span><span className="strong">{p.name}</span><span className={`badge ${p.source.kind === '本人表述' ? 'badge-accent' : ''}`}>{p.source.kind}</span></div>
            <p className="small" style={{ marginTop: 4 }}>{p.idea}</p>
            <p className="tiny muted" style={{ marginTop: 2 }}>AI 会这样用：{p.apply}</p>
            <a className="tiny link" href={p.source.url} target="_blank" rel="noreferrer">{p.source.note} <ExternalLink size={10} style={{ display: 'inline' }} /></a>
          </div>
        ))}
      </div>
      <div className="card card-pad" style={{ marginTop: 14 }}>
        <div className="label row gap-6" style={{ marginBottom: 8 }}><ShieldCheck size={14} />同时始终遵守的护栏</div>
        <ul className="tight small">{data?.guardrails.map((g, i) => <li key={i}>{g}</li>)}</ul>
        <p className="tiny faint" style={{ marginTop: 8 }}>原则提炼自孙宇晨的公开对谈与媒体报道，以及对「孙学」的公开总结和批评；AI 不会以孙宇晨本人的身份发言或编造他的原话。</p>
      </div>
    </section>
  );
}

function Appearance() {
  const { mode, skin, setTheme, setSkin } = useTheme();
  const options = [{ v: 'light', l: '浅色', i: Sun }, { v: 'dark', l: '深色', i: Moon }, { v: 'system', l: '跟随系统', i: Monitor }] as const;
  const fixed = skins.find((k) => k.id === skin)?.scheme;
  return (
    <section className="settings-section">
      <h2>外观</h2>
      <p>主题决定纸面、配色和质感；亮度模式只对跟随模式的主题生效，草稿纸和水墨固定为浅色，星空和极光固定为深色。系统开启「减弱动态效果」或「降低透明度」时，星点闪烁和玻璃模糊会自动关闭。</p>
      <div className="theme-grid" role="radiogroup" aria-label="主题" onKeyDown={(e) => {
        // Arrow keys move the choice, as in a native radio group.
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const i = (skins.findIndex((k) => k.id === skin) + step + skins.length) % skins.length;
        setSkin(skins[i].id);
        (e.currentTarget.children[i] as HTMLElement | undefined)?.focus();
      }}>
        {skins.map((k) => (
          <button key={k.id} role="radio" aria-checked={skin === k.id} tabIndex={skin === k.id ? 0 : -1} className="theme-card card-link" onClick={() => setSkin(k.id)}>
            <span className={`theme-swatch sw-${k.id}`} aria-hidden><i /><i /><b /></span>
            <span className="strong">{k.label}</span>
            <span className="tiny muted">{k.note}</span>
          </button>
        ))}
      </div>
      <h3 style={{ marginTop: 20, fontSize: 14 }}>亮度</h3>
      <div className="row wrap gap-12" role="radiogroup" aria-label="亮度模式" style={{ marginTop: 8 }}>
        {options.map(({ v, l, i: Icon }) => (
          <button key={v} role="radio" aria-checked={mode === v} disabled={Boolean(fixed)} className="card card-link" style={{ padding: 16, width: 140, maxWidth: 'calc(50% - 6px)', textAlign: 'left', borderColor: mode === v ? 'var(--accent)' : undefined, boxShadow: mode === v ? 'var(--ring)' : undefined }} onClick={() => setTheme(v)}>
            <Icon size={18} /><div className="strong" style={{ marginTop: 8 }}>{l}</div>
          </button>
        ))}
      </div>
      {fixed && <p className="tiny faint" style={{ marginTop: 8 }}>当前主题固定为{fixed === 'dark' ? '深色' : '浅色'}，换回「标准」或「液态玻璃」后可以调整亮度。</p>}
    </section>
  );
}

export default function SettingsPage() {
  const [section, setSection] = useState<(typeof sections)[number]['id']>('models');
  // Deep links such as /settings#models (used by error buttons) open that section.
  useEffect(() => {
    const open = () => { const id = window.location.hash.slice(1); const found = sections.find((x) => x.id === id); if (found) setSection(found.id); };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);
  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-header"><div><h1>设置</h1></div></div>
        <div className="settings-layout">
          <nav className="tasks-nav">
            {sections.map(({ id, label, icon: Icon }) => <button key={id} aria-pressed={section === id} onClick={() => setSection(id)}><Icon />{label}</button>)}
          </nav>
          <div>
            <div hidden={section !== 'profile'}><Profile /><div className="card" style={{ marginTop: 16 }}><h3 style={{ marginBottom: 8 }}>对话里记住的事</h3><RememberedFacts /></div></div>
            {section === 'thinking' && <Thinking />}
            {section === 'models' && <Models />}
            {section === 'providers' && <Providers />}
            {section === 'usage' && <Usage />}
            {section === 'explore' && <ExploreSettingsSection />}
            {section === 'invest' && <InvestSettingsSection />}
            {section === 'appearance' && <Appearance />}
            {section === 'backup' && <BackupSection />}
          </div>
        </div>
      </div>
    </div>
  );
}


