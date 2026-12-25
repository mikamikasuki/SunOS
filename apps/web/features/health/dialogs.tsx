'use client';
import { workspaceFetch } from '@/lib/desktop-fetch';
import { Camera, Check, FileUp, Plus, RefreshCw, Scale, Smartphone, Trash2, Upload, Wand2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ModelChip } from '@/components/model-picker';
import { Dialog } from '@/components/ui/dialog';
import { Field, Segmented, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { api, invalidate, useApi } from '@/lib/api';
import { localDate, timeAgo } from '@/lib/format';
import type { HealthProfile, HealthTargets, ModelRef } from '@/lib/types';

const refresh = () => invalidate('/health', '/journal', '/dashboard');

/** Downscale to ≤1600px JPEG in the browser so uploads stay small and models accept them. */
async function toJpeg(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.85);
}

interface FoodItem { name: string; amount: string; kcal: number | null; proteinG: number | null; carbsG: number | null; fatG: number | null }
const mealTypes = [{ value: 'breakfast', label: '早餐' }, { value: 'lunch', label: '午餐' }, { value: 'dinner', label: '晚餐' }, { value: 'snack', label: '加餐' }] as const;
const defaultMealType = () => { const h = new Date().getHours(); return h < 10 ? 'breakfast' : h < 15 ? 'lunch' : h < 21 ? 'dinner' : 'snack'; };

export function MealDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ui = useUi();
  const file = useRef<HTMLInputElement>(null);
  const analysis = useRef<AbortController | null>(null);
  const draftAsset = useRef<string | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [mealType, setMealType] = useState<string>(defaultMealType());
  const [result, setResult] = useState<{ assetId?: string; mealName: string; items: FoodItem[]; confidence?: string; tips?: string; fiberG?: number } | null>(null);
  const [busy, setBusy] = useState<'analyze' | 'save' | null>(null);
  const [model, setModel] = useState<ModelRef | null>(null);
  const discardDraft = () => {
    const id = draftAsset.current;
    draftAsset.current = null;
    if (id) void api(`/health/meals/photo/${id}`, { method: 'DELETE' }).catch(() => {});
  };
  const close = () => {
    analysis.current?.abort();
    analysis.current = null;
    discardDraft();
    onClose();
  };
  useEffect(() => { if (open) { setImage(null); setNote(''); setResult(null); setMealType(defaultMealType()); } }, [open]);

  const pick = async (f: File | undefined) => { if (f) { analysis.current?.abort(); analysis.current = null; discardDraft(); setImage(await toJpeg(f)); setResult(null); } };
  const analyze = async () => {
    const controller = new AbortController();
    analysis.current = controller;
    setBusy('analyze');
    try {
      if (image) {
        const r = await api<any>('/health/meals/photo', { body: { image, note, model }, signal: controller.signal });
        draftAsset.current = r.assetId ?? null;
        if (controller.signal.aborted) { discardDraft(); return; }
        if (r.isFood === false) ui.toast('照片里好像没有食物，可以换一张或直接用文字描述', 'error');
        setResult(r);
      } else {
        if (note.trim().length < 2) { ui.toast('拍一张照片，或者描述一下吃了什么'); return; }
        const r = await api<{ items?: { name: string; amount?: string; kcal: number }[]; kcal: number; proteinG: number; carbsG: number; fatG: number; note?: string; confidence?: string }>('/journal/estimate-meal', { body: { description: note, model } });
        // The text estimate gives macros for the whole meal; split them by each item's share of energy.
        const list = r.items?.length ? r.items : [{ name: note.slice(0, 30), amount: '', kcal: r.kcal }];
        const total = list.reduce((t, i) => t + i.kcal, 0);
        const share = (value: number, kcal: number) => {
          if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(kcal) || kcal < 0 || !Number.isFinite(value) || value < 0) return null;
          const part = value * (kcal / total);
          return Number.isFinite(part) ? Math.round(part) : null;
        };
        setResult({
          mealName: note.slice(0, 30), confidence: r.confidence, tips: r.note,
          items: list.map((i) => ({ name: i.name, amount: i.amount ?? '', kcal: Number.isFinite(i.kcal) && i.kcal >= 0 ? Math.round(i.kcal) : null, proteinG: share(r.proteinG, i.kcal), carbsG: share(r.carbsG, i.kcal), fatG: share(r.fatG, i.kcal) })),
        });
      }
    } catch (e) { if (!controller.signal.aborted) ui.error(e); } finally { if (analysis.current === controller) analysis.current = null; setBusy(null); }
  };
  const nutrients = ['kcal', 'proteinG', 'carbsG', 'fatG'] as const;
  const totals = Object.fromEntries(nutrients.map((key) => {
    const items = result?.items ?? [];
    if (!items.length || items.some((item) => { const value = item[key]; return value === null || !Number.isFinite(value) || value < 0; })) return [key, null];
    const sum = items.reduce((total, item) => total + item[key]!, 0);
    return [key, Number.isFinite(sum) ? sum : null];
  })) as Record<typeof nutrients[number], number | null>;
  const amountLabel = (value: number | null, unit = '') => value === null ? '未知' : `${Math.round(value)}${unit}`;
  const setItem = (i: number, patch: Partial<FoodItem>) => setResult((r) => r && { ...r, items: r.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const save = async () => {
    if (!result) return;
    setBusy('save');
    try {
      await api('/journal', { body: { kind: 'meal', date: localDate(), title: `${mealTypes.find((m) => m.value === mealType)?.label}：${result.mealName}`, body: note, data: { ...totals, kcal: totals.kcal === null ? null : Math.round(totals.kcal), fiberG: result.fiberG, mealType, items: result.items, photoId: result.assetId, confidence: result.confidence, tips: result.tips } } });
      await refresh();
      ui.toast('已记录这一餐', 'success');
      draftAsset.current = null;
      onClose();
    } catch (e) { ui.error(e); } finally { setBusy(null); }
  };

  return (
    <Dialog open={open} onClose={close} size="wide" title="记录饮食" description="拍一张照片，AI 会识别食物并估算热量和营养；也可以只用文字描述。识别结果都可以修改。"
      footer={<>
        <ModelChip value={model} onChange={setModel} feature="health" />
        <div className="grow" />
        <button className="btn" onClick={close}>取消</button>
        {result ? <button className="btn btn-primary" onClick={save} disabled={Boolean(busy)}>{busy === 'save' ? <Spinner /> : <Check />}保存（{amountLabel(totals.kcal, ' kcal')}）</button>
          : <button className="btn btn-primary" onClick={analyze} disabled={Boolean(busy) || (!image && note.trim().length < 2)}>{busy === 'analyze' ? <><Spinner />识别中…</> : <><Wand2 />{image ? '识别营养' : '估算营养'}</>}</button>}
      </>}>
      <Segmented value={mealType} onChange={setMealType} options={mealTypes.map((m) => ({ value: m.value, label: m.label }))} />
      <div className="meal-capture">
        {image ? (
          <div className="meal-photo"><img src={image} alt="这一餐" /><button className="btn btn-sm" onClick={() => file.current?.click()}><RefreshCw />换一张</button></div>
        ) : (
          <button className="meal-drop" onClick={() => file.current?.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files[0]); }}>
            <Camera size={28} /><span className="strong">拍照或选择照片</span><span className="tiny muted">也可以把图片拖到这里</span>
          </button>
        )}
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
        <textarea className="textarea" aria-label="食物描述或补充说明" rows={image ? 2 : 4} placeholder={image ? '补充说明（可选）：份量、做法、没拍到的东西…' : '或者直接描述：一碗牛肉面加一个卤蛋，一杯无糖豆浆'} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {result && (
        <div className="col gap-8">
          <div className="row between"><input className="input input-bare strong" aria-label="餐食名称" style={{ fontSize: 15 }} value={result.mealName} onChange={(e) => setResult({ ...result, mealName: e.target.value })} />
            <span className={`badge ${result.confidence === 'high' ? 'badge-green' : result.confidence === 'medium' ? 'badge-amber' : ''}`}>{result.confidence === 'high' ? '把握较大' : result.confidence === 'medium' ? '大致估算' : '粗略估算'}</span></div>
          <div className="food-table">
            <div className="food-row head"><span>食物</span><span>份量</span><span>热量</span><span>蛋白</span><span>碳水</span><span>脂肪</span><span /></div>
            {result.items.map((it, i) => (
              <div key={i} className="food-row">
                <input className="input input-sm" aria-label={`食物 ${i + 1} 名称`} value={it.name} onChange={(e) => setItem(i, { name: e.target.value })} />
                <input className="input input-sm" aria-label={`食物 ${i + 1} 份量`} value={it.amount} onChange={(e) => setItem(i, { amount: e.target.value })} />
                {nutrients.map((k) => <input key={k} className="input input-sm" type="number" min={0} aria-label={`食物 ${i + 1} ${{ kcal: '热量 kcal', proteinG: '蛋白质 g', carbsG: '碳水 g', fatG: '脂肪 g' }[k]}`} value={it[k] ?? ''} placeholder="未知" onChange={(e) => setItem(i, { [k]: e.target.value === '' ? null : Number(e.target.value) })} />)}
                <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setResult({ ...result, items: result.items.filter((_, j) => j !== i) })} aria-label={`删除食物 ${i + 1}`}><Trash2 /></button>
              </div>
            ))}
            <div className="food-row total"><span>合计</span><span /><span>{amountLabel(totals.kcal)}</span><span>{amountLabel(totals.proteinG, 'g')}</span><span>{amountLabel(totals.carbsG, 'g')}</span><span>{amountLabel(totals.fatG, 'g')}</span><span /></div>
          </div>
          <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setResult({ ...result, items: [...result.items, { name: '', amount: '', kcal: null, proteinG: null, carbsG: null, fatG: null }] })}><Plus />添加一项</button>
          {result.tips && <div className="hint-box">💡 {result.tips}</div>}
        </div>
      )}
    </Dialog>
  );
}

export function WorkoutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ui = useUi();
  const { data } = useApi<{ activities: { id: string; label: string; met: number }[] }>(open ? '/health/profile' : null);
  const [activity, setActivity] = useState('running');
  const [minutes, setMinutes] = useState(30);
  const [intensity, setIntensity] = useState(3);
  const [distance, setDistance] = useState('');
  const [note, setNote] = useState('');
  const [kcal, setKcal] = useState<number | null>(null);
  const [estimateBasis, setEstimateBasis] = useState('');
  const [estimateError, setEstimateError] = useState('');
  useEffect(() => {
    setKcal(null); setEstimateBasis(''); setEstimateError('');
    if (!open) return;
    let current = true;
    const t = setTimeout(() => {
      void api<{ kcal: number; weightKg: number; weightSource: string }>('/health/workouts/estimate', { body: { activity, minutes, intensity } }).then((r) => {
        if (!current) return;
        setKcal(r.kcal);
        setEstimateBasis(r.weightSource === 'reference'
          ? `未填写档案体重，按默认假设 ${r.weightKg} kg 估算（不是你的实际体重）`
          : `档案体重 ${r.weightKg} kg`);
      }).catch((error: unknown) => {
        if (current) setEstimateError(error instanceof Error ? error.message : '运动消耗估算失败');
      });
    }, 200);
    return () => { current = false; clearTimeout(t); };
  }, [open, activity, minutes, intensity]);
  const label = data?.activities.find((a) => a.id === activity)?.label ?? '运动';
  const save = async () => {
    try {
      const estimate = await api<{ kcal: number; weightKg: number; weightSource: string }>('/health/workouts/estimate', { body: { activity, minutes, intensity } }).catch(() => null);
      await api('/journal', { body: { kind: 'workout', date: localDate(), title: `${label} ${minutes} 分钟`, body: note, data: { activity, minutes, intensity, kcal: estimate?.kcal ?? null, kcalEstimate: estimate ? { method: 'MET', weightKg: estimate.weightKg, weightSource: estimate.weightSource } : null, distanceKm: distance ? Number(distance) : undefined, source: 'manual' } } });
      await refresh(); ui.toast(estimate ? '已记录运动' : '已记录运动，消耗未能估算', estimate ? 'success' : 'info'); onClose();
    } catch (e) { ui.error(e); }
  };
  return (
    <Dialog open={open} onClose={onClose} size="wide" title="记录运动" description={`消耗按运动类型、时长和强度估算${estimateBasis ? `，采用${estimateBasis}` : ''}，可直接记录。`}
      footer={<><span className="small muted grow">预计消耗 <b style={{ color: 'var(--text)' }}>{kcal ?? '—'}</b> kcal</span><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save}><Check />保存</button></>}>
      <div className="activity-grid">
        {data?.activities.map((a) => <button key={a.id} className="chip" aria-pressed={activity === a.id} onClick={() => setActivity(a.id)}>{a.label}</button>)}
      </div>
      {estimateError && <p className="small muted" role="status">消耗暂时无法估算：{estimateError}。仍可记录运动。</p>}
      <Field label={`时长：${minutes} 分钟`}><input type="range" min={5} max={180} step={5} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></Field>
      <Field label="强度"><Segmented value={String(intensity)} onChange={(v) => setIntensity(Number(v))} options={[{ value: '1', label: '很轻松' }, { value: '2', label: '轻松' }, { value: '3', label: '中等' }, { value: '4', label: '吃力' }, { value: '5', label: '极限' }]} /></Field>
      <div className="row gap-12">
        <Field label="距离（公里，可选）"><input className="input" style={{ width: 140 }} type="number" step="0.1" value={distance} onChange={(e) => setDistance(e.target.value)} /></Field>
        <div className="grow"><Field label="感受（可选）"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：膝盖有点不舒服" /></Field></div>
      </div>
    </Dialog>
  );
}

export function QuickLogDialog({ kind, onClose }: { kind: 'sleep' | 'weight' | 'water' | null; onClose: () => void }) {
  const ui = useUi();
  const [hours, setHours] = useState(7.5);
  const [quality, setQuality] = useState(3);
  const [bedtime, setBedtime] = useState('23:30');
  const [weight, setWeight] = useState('');
  const [water, setWater] = useState(250);
  const save = async () => {
    try {
      if (kind === 'sleep') await api('/journal', { body: { kind: 'sleep', date: localDate(), title: `睡了 ${hours} 小时`, data: { hours, quality, bedtime } } });
      if (kind === 'weight') await api('/health/metrics', { body: { items: [{ metric: 'weight_kg', value: Number(weight) }] } });
      if (kind === 'water') await api('/health/metrics', { body: { items: [{ metric: 'water_ml', value: water, add: true }] } });
      await refresh(); ui.toast('已记录', 'success'); onClose();
    } catch (e) { ui.error(e); }
  };
  if (!kind) return null;
  return (
    <Dialog open onClose={onClose} title={{ sleep: '记录睡眠', weight: '记录体重', water: '记录饮水' }[kind]} center
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save} disabled={kind === 'weight' && !Number(weight)}><Check />保存</button></>}>
      {kind === 'sleep' && <>
        <Field label={`睡眠时长：${hours} 小时`}><input type="range" min={2} max={12} step={0.25} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></Field>
        <Field label="睡眠质量"><Segmented value={String(quality)} onChange={(v) => setQuality(Number(v))} options={[{ value: '1', label: '很差' }, { value: '2', label: '较差' }, { value: '3', label: '一般' }, { value: '4', label: '不错' }, { value: '5', label: '很好' }]} /></Field>
        <Field label="入睡时间"><input className="input" style={{ width: 140 }} type="time" value={bedtime} onChange={(e) => setBedtime(e.target.value)} /></Field>
      </>}
      {kind === 'weight' && <Field label="体重（公斤）"><input className="input" style={{ width: 160, fontSize: 20, height: 46 }} type="number" step="0.1" autoFocus value={weight} onChange={(e) => setWeight(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} /></Field>}
      {kind === 'water' && <div className="row gap-6 wrap">{[150, 250, 350, 500].map((v) => <button key={v} className="chip" aria-pressed={water === v} onClick={() => setWater(v)}>{v} ml</button>)}</div>}
    </Dialog>
  );
}

export function ProfileDialog({ open, onClose, profile, targets, invalidFields = [] }: { open: boolean; onClose: () => void; profile?: HealthProfile; targets?: HealthTargets; invalidFields?: string[] }) {
  const ui = useUi();
  const [form, setForm] = useState<HealthProfile>({});
  const [changed, setChanged] = useState<(keyof HealthProfile)[]>([]);
  const [saving, setSaving] = useState(false);
  const wasOpen = useRef(false);
  const initial = useRef<HealthProfile>({});
  useEffect(() => { if (open && !wasOpen.current) { initial.current = profile ?? {}; setForm(Object.fromEntries(Object.entries(initial.current).filter(([key]) => !invalidFields.includes(key))) as HealthProfile); setChanged([]); } wasOpen.current = open; }, [open, profile, invalidFields]);
  const set = (k: keyof HealthProfile, v: unknown) => { setForm((current) => ({ ...current, [k]: v === '' ? undefined : v })); setChanged((current) => current.includes(k) ? current : [...current, k]); };
  const setOverride = (key: string, value: string) => {
    if (value !== '' && (!Number.isFinite(Number(value)) || Number(value) < 0)) return;
    setForm((current) => {
      const overrides = { ...(current.overrides ?? {}) };
      if (value === '') delete overrides[key];
      else overrides[key] = Number(value);
      return { ...current, overrides };
    });
    setChanged((current) => current.includes('overrides') ? current : [...current, 'overrides']);
  };
  const clearOverrides = () => {
    setForm((current) => ({ ...current, overrides: {} }));
    setChanged((current) => current.includes('overrides') ? current : [...current, 'overrides']);
  };
  const save = async () => { if (saving) return; setSaving(true); try { await api('/health/profile', { method: 'PATCH', body: { changes: Object.fromEntries(changed.filter((k) => form[k] !== undefined).map((k) => [k, form[k]])), clear: changed.filter((k) => form[k] === undefined), expected: changed.map((key) => ({ key, present: Object.hasOwn(initial.current, key), value: initial.current[key] })) } }); await refresh(); ui.toast('健康档案已更新', 'success'); onClose(); } catch (e) { ui.error(e); } finally { setSaving(false); } };
  return (
    <Dialog open={open} onClose={() => { if (!saving) onClose(); }} size="wide" title="健康档案" description="用于计算基础代谢、每日热量和营养目标，也让 AI 建议更贴合你。只保存在本机。"
      footer={<><button className="btn" onClick={onClose} disabled={saving}>取消</button><button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? '保存中…' : '保存'}</button></>}>
      {invalidFields.length > 0 && <div role="alert">部分历史字段不能在此显示，未修改的原值会保留。<a href="/settings#profile">查看和恢复异常字段</a></div>}
      <fieldset disabled={saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className="form-grid">
        <Field label="性别"><Segmented value={form.sex ?? ''} onChange={(v) => set('sex', v)} options={[{ value: 'male', label: '男' }, { value: 'female', label: '女' }]} /></Field>
        <Field label="出生年份"><input className="input" type="number" value={form.birthYear ?? ''} onChange={(e) => set('birthYear', e.target.value ? Number(e.target.value) : '')} /></Field>
        <Field label="身高（cm）"><input className="input" type="number" value={form.heightCm ?? ''} onChange={(e) => set('heightCm', e.target.value ? Number(e.target.value) : '')} /></Field>
        <Field label="体重（kg）"><input className="input" type="number" step="0.1" value={form.weightKg ?? ''} onChange={(e) => set('weightKg', e.target.value ? Number(e.target.value) : '')} /></Field>
        <Field label="日常活动量">
          <select className="select" value={form.activityLevel ?? 'light'} onChange={(e) => set('activityLevel', e.target.value)}>
            <option value="sedentary">久坐（几乎不运动）</option><option value="light">轻度（每周 1-3 次）</option><option value="moderate">中度（每周 3-5 次）</option><option value="active">高（每周 6-7 次）</option><option value="very_active">很高（体力劳动或每天训练）</option>
          </select>
        </Field>
        <Field label="目标"><Segmented value={form.goal ?? 'maintain'} onChange={(v) => set('goal', v)} options={[{ value: 'lose', label: '减脂' }, { value: 'maintain', label: '保持' }, { value: 'gain', label: '增肌' }]} /></Field>
        <Field label="目标体重（kg，可选）"><input className="input" type="number" step="0.1" value={form.targetWeightKg ?? ''} onChange={(e) => set('targetWeightKg', e.target.value ? Number(e.target.value) : '')} /></Field>
        <Field label="饮食偏好或限制"><input className="input" value={form.diet ?? ''} onChange={(e) => set('diet', e.target.value)} placeholder="素食、乳糖不耐、控糖…" /></Field>
      </div>
      <Field label="健康状况（可选）" help="例如：高血压、轻度脂肪肝、正在备孕。AI 会据此调整建议，但不会替代医生。"><textarea className="textarea" rows={2} value={form.conditions ?? ''} onChange={(e) => set('conditions', e.target.value)} /></Field>
      <div className="form-grid" style={{ marginTop: 16 }}>
        <div className="row gap-8 align-center" style={{ gridColumn: '1 / -1' }}><b>每日目标自定义</b><button type="button" className="btn btn-sm" onClick={clearOverrides} disabled={!Object.keys(form.overrides ?? {}).length}>清空全部自定义</button></div>
        {([
          ['kcal', '每日热量（kcal）', targets?.kcal],
          ['proteinG', '蛋白质（g）', targets?.proteinG],
          ['carbsG', '碳水（g）', targets?.carbsG],
          ['fatG', '脂肪（g）', targets?.fatG],
          ['waterMl', '饮水（ml）', targets?.waterMl],
        ] as const).map(([key, label, target]) => (
          <Field key={key} label={label} help="留空将恢复系统参考默认值；当前目标预览可能包含已有自定义值。">
            <input className="input" type="number" min="0" step="1" value={form.overrides?.[key] ?? ''} placeholder="使用参考默认值" onChange={(e) => setOverride(key, e.target.value)} />
          </Field>
        ))}
      </div>
      </fieldset>
      {targets && <div className="targets-preview">当前目标：每日 <b>{targets.kcal ?? '未知'}</b> kcal · 蛋白 <b>{targets.proteinG ?? '未知'}</b>g · 碳水 <b>{targets.carbsG ?? '未知'}</b>g · 脂肪 <b>{targets.fatG ?? '未知'}</b>g · 步数 <b>{targets.steps ?? '未知'}</b>{targets.bmr ? <> · 基础代谢 <b>{targets.bmr}</b> · 每日消耗 <b>{targets.tdee ?? '未知'}</b></> : null}{targets.bmi ? <> · BMI <b>{targets.bmi}</b></> : null}</div>}
    </Dialog>
  );
}

export function ImportDialog({ open, onClose, sources }: { open: boolean; onClose: () => void; sources: { kind: string; source: string; n: number; last: string }[] }) {
  const ui = useUi();
  const { data: imports, mutate } = useApi<{ items: { id: string; source: string; filename: string; status: string; stats: any; error: string | null; createdAt: string }[] }>(open ? '/health/imports' : null, { refreshInterval: (d) => (d?.items.some((i) => i.status === 'running') ? 2000 : 0) });
  const [tab, setTab] = useState<'apple' | 'auto' | 'csv'>('apple');
  const [uploading, setUploading] = useState(false);
  const [csv, setCsv] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setUploading(true);
    try {
      const res = await workspaceFetch(`/api/health/import/apple?name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'content-type': f.name.endsWith('.xml') ? 'application/xml' : 'application/zip' }, body: f });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error?.message ?? `上传失败（${res.status}）`);
      ui.toast('已上传，正在后台导入，可以先关闭这个窗口', 'success');
      await mutate();
    } catch (e) { ui.error(e); } finally { setUploading(false); }
  };
  const importCsv = async () => { try { const r = await api<{ saved: number }>('/health/import/csv', { body: { text: csv } }); ui.toast(`已导入 ${r.saved} 条数据`, 'success'); setCsv(''); await refresh(); await mutate(); } catch (e) { ui.error(e); } };
  const endpoint = typeof window !== 'undefined' ? `${window.location.origin}/api/health/ingest` : '/api/health/ingest';
  return (
    <Dialog open={open} onClose={() => { onClose(); void refresh(); }} size="wide" title="连接健康数据" description="把手机和手表记录的步数、睡眠、心率、体重等数据带进来，和你的饮食、运动记录一起分析。">
      <Segmented value={tab} onChange={setTab} options={[{ value: 'apple', label: 'Apple 健康', icon: <Smartphone /> }, { value: 'auto', label: '自动同步', icon: <RefreshCw /> }, { value: 'csv', label: 'CSV 表格', icon: <FileUp /> }]} />
      {tab === 'apple' && (
        <div className="col gap-12">
          <ol className="tight small">
            <li>在 iPhone 上打开「健康」App，点右上角头像。</li>
            <li>滑到底部，点「导出所有健康数据」，等待生成 <code>导出.zip</code>。</li>
            <li>把文件隔空投送或存到电脑，在这里上传（支持 .zip 或解压后的 export.xml）。</li>
          </ol>
          <button className="meal-drop" style={{ minHeight: 120 }} onClick={() => file.current?.click()} disabled={uploading} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void upload(e.dataTransfer.files[0]); }}>
            {uploading ? <Spinner large /> : <Upload size={26} />}<span className="strong">{uploading ? '上传中…' : '选择或拖入导出文件'}</span><span className="tiny muted">导入最近一年的步数、活动消耗、锻炼、睡眠、心率、HRV、体重、血氧、血压和训练记录</span>
          </button>
          <input ref={file} type="file" accept=".zip,.xml" hidden onChange={(e) => void upload(e.target.files?.[0])} />
        </div>
      )}
      {tab === 'auto' && (
        <div className="col gap-12 small">
          <p>让手机每天自动把数据推送到 SunOS，适合 <b>Health Auto Export</b>（iOS）或「快捷指令」自动化：</p>
          <div className="code-line"><span className="mono">POST {endpoint}</span></div>
          <p className="muted">支持 Health Auto Export 的 JSON 格式，或简单格式：<code>{'{"items":[{"metric":"steps","value":8200,"date":"2026-10-22"}]}'}</code>。可用指标：steps、active_kcal、exercise_min、sleep_hours、resting_hr、hrv、weight_kg、body_fat_pct、spo2、bp_sys、bp_dia、water_ml。</p>
          <p className="tiny faint">SunOS 默认只接受本机访问。手机推送需要和电脑在同一局域网，并在启动服务时设置 SUNOS_ALLOW_LAN=true。</p>
        </div>
      )}
      {tab === 'csv' && (
        <div className="col gap-8">
          <p className="small muted">第一行是表头，需要一列「日期」，其余列用指标名或中文名（步数、体重、睡眠、静息心率、饮水…）。适合从 Google 健康、华为运动健康、小米运动等导出的数据。</p>
          <textarea className="textarea mono" aria-label="健康数据CSV内容" rows={7} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'日期,步数,体重,睡眠\n2026-10-20,8200,68.5,7.2\n2026-10-21,10400,68.3,6.8'} />
          <button className="btn btn-primary" style={{ alignSelf: 'flex-end' }} disabled={!csv.trim()} onClick={importCsv}>导入</button>
        </div>
      )}
      {(imports?.items.length || sources.length) ? (
        <div className="col gap-6">
          <div className="label">已连接的数据</div>
          {sources.map((s) => (
            <div key={s.source} className="source-row"><Scale size={14} className="faint" /><span className="small grow">{s.source.replace(/^apple:/, 'Apple · ').replace(/^manual$/, '手动记录').replace(/^auto$/, '自动同步').replace(/^csv$/, 'CSV 导入')}</span><span className="tiny faint">{s.n} 条 · 最新 {s.last}</span></div>
          ))}
          {imports?.items.slice(0, 5).map((i) => (
            <div key={i.id} className="source-row">
              {i.status === 'running' ? <Spinner /> : i.status === 'done' ? <Check size={14} style={{ color: 'var(--green)' }} /> : <span style={{ color: i.status === 'unknown' ? 'var(--amber)' : 'var(--red)' }}>!</span>}
              <span className="small grow truncate">{i.filename || i.source}{i.status === 'done' && i.stats?.days ? ` · ${i.stats.days} 天数据，${i.stats.workouts ?? 0} 次训练` : i.status === 'done' && i.stats?.points ? ` · ${i.stats.points} 条` : ''}{i.error ? ` · ${i.error}` : ''}</span>
              <span className="tiny faint">{timeAgo(i.createdAt)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </Dialog>
  );
}

