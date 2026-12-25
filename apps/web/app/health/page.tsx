'use client';
import { ApiImage } from '@/components/api-image';
import { Activity, AlertTriangle, Camera, Flag, MessageSquare, Trash2, CheckSquare, ChevronDown, Droplets, Dumbbell, Heart, Link2, Moon, Plus, Scale, Sparkles, Stethoscope, Target, Utensils, UserCog } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BarChart, LineChart, MacroBars, Rings } from '@/components/charts';
import { ModelChip } from '@/components/model-picker';
import { Menu } from '@/components/ui/menu';
import { Empty, Markdown, PageLoading, Spinner } from '@/components/ui/misc';
import { useUi } from '@/components/ui/toast';
import { WeekBase } from '@/features/health/week-base';
import { ChatPanel } from '@/components/chat/chat-panel';
import { ImportDialog, MealDialog, ProfileDialog, QuickLogDialog } from '@/features/health/dialogs';
import { lastSeed, TrainingPanel, WeekStats, WorkoutLogger, type TrainingData } from '@/features/health/training';
import { FitnessGoals, GoalsStrip, useFitnessGoals } from '@/features/health/fitness-goals';
import { TabList } from '@/components/tab-list';
import { api, invalidate, useApi } from '@/lib/api';
import { clock, longDate, timeAgo } from '@/lib/format';
import { PatternsCard } from '@/features/health/patterns';
import { SignalsCard } from '@/features/health/signals';
import { SuggestFlow } from '@/features/workflows/suggestions';
import type { HealthDashboard, HealthDay, HealthReport, ModelRef } from '@/lib/types';

const short = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const knownNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const series = (days: HealthDay[], key: keyof HealthDay) => days.map((d) => ({ label: short(d.date), value: (d[key] as number | null) ?? null, hint: d.date }));
const workoutLabel: Record<string, string> = { walking: '步行', brisk_walking: '快走', running: '跑步', cycling: '骑行', swimming: '游泳', strength: '力量训练', hiit: 'HIIT', yoga: '瑜伽', pilates: '普拉提', hiking: '徒步', basketball: '篮球', football: '足球', badminton: '羽毛球', tennis: '网球', table_tennis: '乒乓球', rowing: '划船机', elliptical: '椭圆机', jump_rope: '跳绳', dance: '跳舞', stretching: '拉伸', other: '运动' };

function scoreTone(score: number | null) {
  if (score === null) return 'var(--text-3)';
  return score >= 80 ? 'var(--status-good)' : score >= 60 ? 'var(--status-warning)' : 'var(--status-serious)';
}

function ReportView({ report, onClose }: { report: HealthReport; onClose?: () => void }) {
  const ui = useUi();
  const add = async (r: HealthReport['recommendations'][number]) => {
    try { await api('/tasks', { body: { title: r.title, notes: `${r.action}\n\n${r.why}`, dueDate: null } }); await invalidate('/tasks', '/dashboard'); ui.toast('已加入待办', 'success'); } catch (e) { ui.error(e); }
  };
  const levelLabel = { info: '提示', watch: '留意', doctor: '建议就医' };
  return (
    <div className="report">
      <div className="report-head">
        <div className="report-score" style={{ color: scoreTone(report.score) }}>{report.score}</div>
        <div className="grow">
          <div className="tiny faint">{report.kind === 'day' ? '今日分析' : report.kind === 'week' ? '7 天分析' : '30 天分析'} · {timeAgo(report.createdAt)}</div>
          <div className="strong" style={{ fontSize: 16 }}>{report.headline}</div>
        </div>
        {onClose && <button className="btn btn-ghost btn-sm" onClick={onClose}>收起</button>}
      </div>
      <Markdown>{report.summary}</Markdown>
      {report.concerns?.length > 0 && (
        <div className="col gap-6">
          {report.concerns.map((c, i) => (
            <div key={i} className={`concern concern-${c.level}`}>
              {c.level === 'doctor' ? <Stethoscope size={15} /> : <AlertTriangle size={15} />}
              <div><div className="small strong">{c.title}<span className="concern-tag">{levelLabel[c.level]}</span></div><div className="tiny">{c.detail}</div></div>
            </div>
          ))}
        </div>
      )}
      <div className="label" style={{ marginTop: 6 }}>建议</div>
      <div className="col gap-8">
        {report.recommendations?.map((r, i) => (
          <div key={i} className="rec">
            <span className="badge">{r.area}</span>
            <div className="grow"><div className="small strong">{r.title}</div><div className="tiny muted">{r.action}</div><div className="tiny faint">{r.why}</div></div>
            <button className="btn btn-ghost btn-icon btn-sm" title="加入待办" onClick={() => add(r)}><CheckSquare /></button>
          </div>
        ))}
      </div>
      {report.sections && (
        <div className="report-sections">
          {([['nutrition', '饮食', Utensils], ['activity', '活动', Activity], ['sleep', '睡眠', Moon], ['recovery', '恢复', Heart]] as const).map(([k, l, Icon]) => (
            <div key={k}><div className="label row gap-6"><Icon size={13} />{l}</div><p className="small muted">{report.sections[k]}</p></div>
          ))}
        </div>
      )}
      {report.highlights?.length > 0 && <div className="small"><b>做得好的：</b>{report.highlights.join('；')}</div>}
      {report.sunView && <div className="sun-take small"><b className="row gap-6"><Target size={13} />孙学视角</b><Markdown>{report.sunView}</Markdown></div>}
      <p className="tiny faint">这份分析只看得到你记录的饮食、运动、睡眠和体征数据，看不到化验结果和病史；身体出现明显变化时，带着这些记录去看医生，医生能更快判断。</p>
    </div>
  );
}

export default function HealthPage() {
  const ui = useUi();
  const { data, error } = useApi<HealthDashboard>('/health/dashboard?days=30', { refreshInterval: 60000 });
  const [dialog, setDialog] = useState<'meal' | 'workout' | 'profile' | 'import' | null>(null);
  const [quick, setQuick] = useState<'sleep' | 'weight' | 'water' | null>(null);
  const [reportBusy, setReportBusy] = useState<string | null>(null);
  const [model, setModel] = useState<ModelRef | null>(null);
  const [showReport, setShowReport] = useState(false);
  const [chat, setChat] = useState<string | null>(null);
  const [openGoal, setOpenGoal] = useState<string | null>(null);
  const [tab, setTabState] = useState<'overview' | 'training' | 'goals'>('overview');
  const training = useApi<TrainingData>('/health/training?days=28');
  const goals = useFitnessGoals();
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tab');
    if (t === 'training' || t === 'goals') setTabState(t);
  }, []);
  const setTab = (t: typeof tab) => {
    setTabState(t);
    const url = new URL(window.location.href);
    if (t === 'overview') url.searchParams.delete('tab'); else url.searchParams.set('tab', t);
    window.history.replaceState(null, '', url);
    window.scrollTo({ top: 0 });
  };
  // The lean-muscle set target, when such a goal is active, colours the muscle bars on the training tab.
  const setTarget = goals.data?.items.some((g) => g.status === 'active' && g.kind === 'lean_muscle') ? 10 : goals.data?.items.some((g) => g.status === 'active' && (g.kind === 'strength' || g.kind === 'fat_loss')) ? 6 : null;

  if (!data) return error ? <div className="page"><div className="page-inner"><p role="alert">健康页面读取失败，请稍后重试。也可以到设置中检查健康档案。</p><a href="/settings#profile">检查健康档案</a></div></div> : <PageLoading />;
  const { today: t, targets: g } = data;
  const noKnownKcal = t.kcalIn === null;
  const recent = data.days.slice(-14);
  const profileMissing = typeof data.profile.weightKg !== 'number' || !Number.isFinite(data.profile.weightKg) || data.profile.weightKg <= 0
    || typeof data.profile.heightCm !== 'number' || !Number.isFinite(data.profile.heightCm) || data.profile.heightCm <= 0;
  const generate = async (range: 'day' | 'week' | 'month') => {
    setReportBusy(range);
    try { await api('/health/report', { body: { range, model } }); await invalidate('/health'); setShowReport(true); } catch (e) { ui.error(e); } finally { setReportBusy(null); }
  };
  const rings = [
    { key: 'kcal', label: '饮食', value: t.missingMealFields?.kcal ? null : t.kcalIn, max: g.kcal, color: 'var(--series-2)', display: noKnownKcal ? '热量未知' : t.missingMealFields?.kcal ? `已知 ${t.kcalIn} kcal，部分缺失` : `${t.kcalIn} / ${g.kcal ?? '目标未知'} kcal` },
    { key: 'steps', label: '步数', value: t.steps, max: g.steps, color: 'var(--series-1)', display: t.steps !== null ? `${t.steps.toLocaleString()} 步` : '无数据' },
    { key: 'exercise', label: '锻炼', value: t.missingWorkoutMinutes ? null : t.exerciseMin, max: g.exerciseMinWeek === null ? null : Math.round(g.exerciseMinWeek / 5), color: 'var(--series-3)', display: t.exerciseMin === null ? '锻炼时长未知' : `${t.missingWorkoutMinutes ? '已知 ' : ''}${t.exerciseMin} 分钟${t.missingWorkoutMinutes ? '，部分缺失' : ''}` },
    { key: 'sleep', label: '睡眠', value: t.missingSleepHours ? null : t.sleepHours, max: g.sleepHours, color: 'var(--series-7)', display: t.sleepHours == null ? '未记录' : `${t.missingSleepHours ? '已知 ' : ''}${t.sleepHours} 小时${t.missingSleepHours ? '，部分缺失' : ''}` },
  ];

  return (
    <div className="page">
      <div className="page-inner health">
        <div className="page-header">
          <div><p className="faint small">{longDate(data.date)}</p><h1>健康</h1></div>
          <div className="row wrap gap-6">
            <button className="btn btn-primary" onClick={() => setDialog('meal')}><Camera />拍照记饮食</button>
            <button className="btn" onClick={() => setDialog('workout')}><Dumbbell />记录训练</button>
            <button className="btn" onClick={() => setChat('')}><MessageSquare />问健康助手</button>
            <Menu trigger={(p) => <button className="btn" {...p}><Plus />记一笔<ChevronDown /></button>} items={[
              { label: '睡眠', icon: <Moon />, onSelect: () => setQuick('sleep') },
              { label: '体重', icon: <Scale />, onSelect: () => setQuick('weight') },
              { label: '喝水', icon: <Droplets />, onSelect: () => setQuick('water') },
              { separator: true },
              { label: '健康档案与目标', icon: <UserCog />, onSelect: () => data.invalidProfile ? window.location.assign('/settings#profile') : setDialog('profile') },
              { label: '连接健康数据', icon: <Link2 />, onSelect: () => setDialog('import') },
            ]} />
          </div>
        </div>

        {data.invalidProfile && <div role="alert" className="card card-pad">历史健康档案格式无法读取，原值仍保留。当前目标使用参考值，<a href="/settings#profile">前往设置检查和恢复档案</a>。</div>}
        {!data.invalidProfile && !!data.invalidProfileFields?.length && <div role="alert" className="card card-pad">健康档案含有无法直接编辑的历史字段，原值仍保留。<a href="/settings#profile">查看和恢复异常字段</a>。</div>}
        {profileMissing && !data.invalidProfile && (
          <div className="setup-banner">
            <UserCog size={18} /><div className="grow"><div className="small strong">当前使用参考目标</div><div className="tiny muted">当前营养与活动目标含通用默认值，可以直接记录；填写健康档案或自定目标后可调整。</div></div>
            <button className="btn btn-sm btn-primary" onClick={() => setDialog('profile')}>去填写</button>
            {!data.sources.length && <button className="btn btn-sm" onClick={() => setDialog('import')}><Link2 />连接健康数据</button>}
          </div>
        )}

        <TabList className="tabs health-tabs" role="tablist" aria-label="健康">
          {([['overview', '概览'], ['training', '训练'], ['goals', '目标']] as const).map(([k, l]) => <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}{k === 'goals' && !!goals.data?.items.filter((g) => g.status === 'active').length && <span className="badge">{goals.data.items.filter((g) => g.status === 'active').length}</span>}</button>)}
        </TabList>

        {tab === 'training' && <TrainingPanel target={setTarget} />}
        {tab === 'goals' && <FitnessGoals onAsk={(text) => setChat(text)} />}

        {tab === 'overview' && <>
        <div className="health-top">
          <section className="card card-pad score-card">
            <div className="label">今日健康分</div>
            <div className="hero-score" style={{ color: scoreTone(data.score.total) }}>{data.score.total ?? '—'}</div>
            <div className="col gap-6" style={{ width: '100%' }}>
              {data.score.parts.map((p) => (
                <div key={p.key}><div className="score-part"><span className="small">{p.label}</span><div className="macro-track grow"><span style={{ width: `${p.value}%`, background: scoreTone(p.value) }} /></div><span className="tiny faint" style={{ width: 26, textAlign: 'right' }}>{p.value}</span></div>{!!p.missing?.length && <div className="tiny faint">已记录部分得分 {p.value} / {p.coverage}；未记录{p.missing.join('、')}，不代表零活动。</div>}</div>
              ))}
              {!data.score.parts.length && <p className="tiny faint">今天还没有数据。记录一餐或连接健康数据后显示。</p>}
            </div>
          </section>
          <section className="card card-pad"><div className="label" style={{ marginBottom: 10 }}>今天</div><Rings rings={rings} /></section>
          <section className="card card-pad advice-card">
            <div className="row between"><div className="label row gap-6"><Sparkles size={13} />AI 健康建议</div><ModelChip value={model} onChange={setModel} feature="health" /></div>
            {data.report ? (
              <>
                <div className="strong" style={{ marginTop: 6 }}>{data.report.headline}</div>
                <ul className="tight small">{data.report.recommendations?.slice(0, 3).map((r, i) => <li key={i}><b>{r.title}</b>：{r.action}</li>)}</ul>
                {data.report.concerns?.some((c) => c.level === 'doctor') && <div className="concern concern-doctor" style={{ marginTop: 8 }}><Stethoscope size={14} /><span className="tiny">{data.report.concerns.find((c) => c.level === 'doctor')!.title}：建议咨询医生</span></div>}
                <div className="tiny faint" style={{ marginTop: 6 }}>{timeAgo(data.report.createdAt)}生成</div>
              </>
            ) : <p className="small muted" style={{ marginTop: 6 }}>让 AI 综合饮食、运动、睡眠和身体数据，给你一份带优先级的建议。</p>}
            <div className="row gap-6 wrap" style={{ marginTop: 'auto', paddingTop: 10 }}>
              <button className="btn btn-sm btn-soft" onClick={() => generate('day')} disabled={Boolean(reportBusy)}>{reportBusy === 'day' ? <Spinner /> : null}分析今天</button>
              <button className="btn btn-sm" onClick={() => generate('week')} disabled={Boolean(reportBusy)}>{reportBusy === 'week' ? <Spinner /> : null}7 天报告</button>
              {data.report && <button className="btn btn-sm btn-ghost" onClick={() => setShowReport(!showReport)}>{showReport ? '收起' : '查看完整报告'}</button>}
            </div>
          </section>
        </div>
        {showReport && data.report && <section className="card card-pad" style={{ marginTop: 14 }}><ReportView report={data.report} onClose={() => setShowReport(false)} /></section>}

        {training.data && (
          <section className="card card-pad" style={{ marginTop: 14 }}>
            <div className="row between"><h3 className="sec-h" style={{ margin: 0 }}><Dumbbell size={16} />本周训练</h3><button className="btn btn-sm btn-ghost" onClick={() => setTab('training')}>训练详情</button></div>
            <div style={{ marginTop: 10 }}><WeekStats w={training.data.summary.week} /></div>
          </section>
        )}
        <GoalsStrip onOpen={() => setTab('goals')} />
        <WeekBase data={data} />
        <SignalsCard />
        <SuggestFlow ids={['body-signal-alert']} />
        <PatternsCard />

        {(data.goals.length > 0 || Boolean(data.invalidGoals)) && <section className="card card-pad" style={{ marginTop: 14 }}>
          <div className="row between"><h3 className="sec-h" style={{ margin: 0 }}><Flag size={16} />其他健康目标</h3><button className="btn btn-sm" onClick={() => setChat('我想设定一个健康目标：')}><Sparkles />和 AI 一起制定</button></div>
          {Boolean(data.invalidGoals) && <p className="small muted">部分历史目标的数据无法识别，原始档案已保留，以下仅显示可读取的目标。</p>}
          {!!data.ambiguousGoalIds?.length && <p className="small muted">部分历史目标的编号重复，暂时无法单独修改或删除；原始档案已保留。</p>}
          {data.goals.length ? (
            <div className="goal-grid">
              {data.goals.map((g, index) => (
                <div key={`${g.id}:${index}`} className="goal">
                  <div className="row between"><span className="strong small">{g.title}</span>
                    <button className="btn btn-ghost btn-icon btn-sm" aria-label="删除目标" disabled={data.ambiguousGoalIds?.includes(g.id)} onClick={async () => {
                      if (!(await ui.confirm({ title: `删除目标「${g.title}」？`, danger: true, confirmLabel: '删除' }))) return;
                      try { await api(`/health/goals/${encodeURIComponent(g.id)}`, { method: 'DELETE', ...(data.goalRevisions?.[index] ? { body: { expectedRevision: data.goalRevisions[index] } } : {}) }); setOpenGoal(null); await invalidate('/health'); } catch (e) { ui.error(e); }
                    }}><Trash2 /></button></div>
                  {g.metric && (
                    <>
                      <div className="tiny muted">当前 {g.current ?? '—'} → 目标 {g.target ?? '未知'}{g.deadline ? ` · 截止 ${g.deadline}` : ''}</div>
                      {g.percent != null && <div className="macro-track"><span style={{ width: `${g.percent}%`, background: 'var(--series-1)' }} /></div>}
                    </>
                  )}
                  {g.plan && <button className="link tiny" style={{ alignSelf: 'flex-start' }} onClick={() => setOpenGoal(openGoal === `${g.id}:${index}` ? null : `${g.id}:${index}`)}>{openGoal === `${g.id}:${index}` ? '收起方案' : '查看执行方案'}</button>}
                  {openGoal === `${g.id}:${index}` && g.plan && <div className="goal-plan"><Markdown>{g.plan}</Markdown></div>}
                  <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} disabled={data.ambiguousGoalIds?.includes(g.id)} onClick={() => setChat(`调整我的健康目标「${g.title}」：`)}><MessageSquare />用对话调整</button>
                </div>
              ))}
            </div>
          ) : null}
        </section>}

        <div className="row between" style={{ margin: '24px 0 12px' }}>
          <h2 style={{ fontSize: 16 }}>趋势</h2>
        </div>

        <div className="health-grid">
          <section className="card card-pad">
            <div className="row between"><h3 className="sec-h"><Utensils size={16} />今日饮食</h3><button className="btn btn-ghost btn-sm" onClick={() => setDialog('meal')}><Camera />记录</button></div>
            <div className="kcal-line"><b>{noKnownKcal ? '未知' : t.missingMealFields?.kcal ? `已知 ${t.kcalIn}` : t.kcalIn}</b><span className="faint"> / {g.kcal ?? '目标未知'} kcal</span>{g.kcal !== null && t.kcalIn !== null && !t.missingMealFields?.kcal && <span className="tiny muted" style={{ marginLeft: 'auto' }}>{g.kcal - t.kcalIn >= 0 ? `还可以吃 ${g.kcal - t.kcalIn}` : `超出 ${t.kcalIn - g.kcal}`} kcal</span>}</div>
            <MacroBars items={[
              { label: '蛋白质', value: t.proteinG, target: g.proteinG, color: 'var(--series-1)', unit: 'g', incomplete: !!t.missingMealFields?.proteinG, unknown: !!t.meals && t.missingMealFields?.proteinG === t.meals },
              { label: '碳水', value: t.carbsG, target: g.carbsG, color: 'var(--series-2)', unit: 'g', incomplete: !!t.missingMealFields?.carbsG, unknown: !!t.meals && t.missingMealFields?.carbsG === t.meals },
              { label: '脂肪', value: t.fatG, target: g.fatG, color: 'var(--series-3)', unit: 'g', incomplete: !!t.missingMealFields?.fatG, unknown: !!t.meals && t.missingMealFields?.fatG === t.meals },
            ]} />
            {t.missingMealFields && Object.values(t.missingMealFields).some(Boolean) && <p className="tiny muted">仅汇总有效数值；缺失或无效：热量 {t.missingMealFields.kcal} 条、蛋白质 {t.missingMealFields.proteinG} 条、碳水 {t.missingMealFields.carbsG} 条、脂肪 {t.missingMealFields.fatG} 条。可在日记中补充。</p>}
            <div className="meal-list">
              {data.meals.map((m) => (
                <div key={m.id} className="meal-item">
                  {typeof m.data?.photoId === 'string' ? <ApiImage src={`/api/assets/${m.data.photoId}`} alt="" /> : <span className="meal-ph"><Utensils size={16} /></span>}
                  <div className="grow" style={{ minWidth: 0 }}><div className="small strong truncate">{m.title || m.body}</div><div className="tiny faint">{clock(m.createdAt)} · 蛋白 {knownNumber(m.data?.proteinG) ?? '—'}g · 碳水 {knownNumber(m.data?.carbsG) ?? '—'}g · 脂肪 {knownNumber(m.data?.fatG) ?? '—'}g</div></div>
                  <span className="small strong">{knownNumber(m.data?.kcal) ?? '—'}</span>
                </div>
              ))}
              {!data.meals.length && <Empty compact icon={<Camera />} title="今天还没记录饮食">拍张照，AI 帮你估算热量和营养。</Empty>}
            </div>
          </section>
          <section className="card card-pad">
            <h3 className="sec-h"><Utensils size={16} />每日热量摄入</h3>
            <BarChart label="每日热量摄入" data={data.days.map((d) => ({ label: short(d.date), value: d.meals && !d.missingMealFields?.kcal ? d.kcalIn : null, hint: `${d.date} · ${d.meals} 餐${d.missingMealFields?.kcal ? ' · 热量缺失' : ''}` }))} target={g.kcal} unit=" kcal" color="var(--series-2)" />
            <div className="tiny faint">近 7 天完整记录日平均 {data.week.kcalAvg ?? '—'} kcal</div>
          </section>
          <section className="card card-pad">
            <h3 className="sec-h"><Activity size={16} />步数</h3>
            <BarChart label="每日步数" data={series(recent.length < 14 ? data.days : data.days, 'steps')} target={g.steps} unit=" 步" />
            <div className="row gap-16 tiny faint"><span>近 7 天平均 {data.week.stepsAvg?.toLocaleString() ?? '—'} 步</span><span>本周锻炼 {data.week.exerciseMin === null ? '未知' : `${data.week.missingWorkoutMinutes ? '已知 ' : ''}${data.week.exerciseMin}`} / {g.exerciseMinWeek ?? '目标未知'} 分钟{data.week.missingWorkoutMinutes ? `，${data.week.missingWorkoutMinutes} 条缺时长` : ''}</span></div>
          </section>
          <section className="card card-pad">
            <div className="row between"><h3 className="sec-h"><Moon size={16} />睡眠</h3><button className="btn btn-ghost btn-sm" onClick={() => setQuick('sleep')}><Plus />记录</button></div>
            <BarChart label="每晚睡眠时长" data={data.days.map((d) => ({ label: short(d.date), value: d.missingSleepHours ? null : d.sleepHours, hint: `${d.date}${d.missingSleepHours ? ' · 部分时长缺失' : ''}` }))} target={g.sleepHours} unit=" 小时" color="var(--series-7)" format={(v) => String(Math.abs(v) > Number.MAX_VALUE / 10 ? v : Math.round(v * 10) / 10)} />
            <div className="tiny faint">近 7 天平均 {data.week.sleepAvg ?? '—'} 小时 · 目标 {g.sleepHours ?? '未知'} 小时{data.days.slice(-7).some((d) => d.missingSleepHours) ? ' · 缺失时长的日期未计入平均' : ''}</div>
          </section>
          <section className="card card-pad">
            <h3 className="sec-h"><Heart size={16} />静息心率</h3>
            <LineChart label="静息心率" data={series(data.days, 'restingHr')} unit=" bpm" color="var(--series-8)" />
            <div className="tiny faint">近 7 天平均 {data.week.restingHrAvg ?? '—'} bpm。越低通常代表心肺越好、恢复越充分。</div>
          </section>
          <section className="card card-pad">
            <h3 className="sec-h"><Activity size={16} />心率变异性（HRV）</h3>
            <LineChart label="心率变异性" data={series(data.days, 'hrv')} unit=" ms" color="var(--series-3)" />
            <div className="tiny faint">近 7 天平均 {data.week.hrvAvg ?? '—'} ms。和自己的基线比较，明显下降时注意休息。</div>
          </section>
          <section className="card card-pad">
            <div className="row between"><h3 className="sec-h"><Scale size={16} />体重</h3><button className="btn btn-ghost btn-sm" onClick={() => setQuick('weight')}><Plus />记录</button></div>
            <div className="kcal-line"><b>{data.weight.latest ?? '—'}</b><span className="faint"> kg</span>{data.weight.change !== null && <span className="tiny" style={{ marginLeft: 8, color: 'var(--text-2)' }}>{data.weight.change > 0 ? '+' : ''}{data.weight.change} kg（30 天）</span>}{data.weight.target && <span className="tiny muted" style={{ marginLeft: 'auto' }}>目标 {data.weight.target} kg</span>}</div>
            {data.weight.latestDate ? <div className="tiny faint">记录日期 {data.weight.latestDate}</div> : data.weight.latestSource === 'profile' ? <div className="tiny faint">来自健康档案，记录日期未知</div> : null}
            <LineChart label="体重" data={series(data.days, 'weightKg')} target={data.weight.target} unit=" kg" color="var(--series-1)" />
          </section>
          <section className="card card-pad">
            <div className="row between"><h3 className="sec-h"><Dumbbell size={16} />最近运动</h3><div className="row gap-2"><button className="btn btn-ghost btn-sm" onClick={() => setTab('training')}>全部</button><button className="btn btn-ghost btn-sm" onClick={() => setDialog('workout')}><Plus />记录</button></div></div>
            <div className="col gap-2">
              {data.workouts.map((w) => (
                <div key={w.id} className="meal-item">
                  <span className="meal-ph tone-green"><Dumbbell size={15} /></span>
                  <div className="grow"><div className="small strong">{typeof w.data?.activity === 'string' ? workoutLabel[w.data.activity] ?? w.title : w.title}</div><div className="tiny faint">{w.date} · {knownNumber(w.data?.minutes) ?? '—'} 分钟{knownNumber(w.data?.distanceKm) !== null ? ` · ${knownNumber(w.data?.distanceKm)} km` : ''}{w.data?.source === 'apple' ? ' · Apple' : ''}</div></div>
                  <span className="small">{knownNumber(w.data?.kcal) !== null ? `${knownNumber(w.data?.kcal)} kcal` : ''}</span>
                </div>
              ))}
              {!data.workouts.length && <Empty compact icon={<Dumbbell />} title="还没有运动记录" />}
            </div>
          </section>
          <section className="card card-pad">
            <div className="row between"><h3 className="sec-h"><Droplets size={16} />饮水</h3><button className="btn btn-ghost btn-sm" onClick={() => setQuick('water')}><Plus />喝水</button></div>
            <div className="kcal-line"><b>{t.waterMl == null ? '未知' : `${t.invalidWaterRecords ? '已知 ' : ''}${t.waterMl}`}</b><span className="faint"> / {g.waterMl ?? '目标未知'} ml</span></div>
            {!!t.invalidWaterRecords && <p className="tiny muted">{t.invalidWaterRecords} 条饮水记录无效{t.waterMl == null ? '。' : '，显示有效记录的已知小计。'}</p>}
            <BarChart label="每日饮水" data={data.days.map((d) => ({ label: short(d.date), value: d.invalidWaterRecords ? null : d.waterMl, hint: `${d.date}${d.invalidWaterRecords ? ' · 部分记录无效' : ''}` }))} target={g.waterMl} unit=" ml" color="var(--series-1)" height={110} />
          </section>
          <section className="card card-pad">
            <div className="row between"><h3 className="sec-h"><Link2 size={16} />数据来源</h3><button className="btn btn-ghost btn-sm" onClick={() => setDialog('import')}>管理</button></div>
            {data.sources.length ? data.sources.map((s) => <div key={s.source} className="source-row"><span className="small grow">{s.source.replace(/^apple:/, 'Apple · ').replace(/^manual$/, '手动记录').replace(/^auto$/, '自动同步').replace(/^csv$/, 'CSV')}</span><span className="tiny faint">最新 {s.last}</span></div>)
              : <Empty compact icon={<Link2 />} title="还没连接设备数据" action={<button className="btn btn-sm" onClick={() => setDialog('import')}>连接</button>}>导入 Apple 健康，或设置自动同步，步数、睡眠、心率会自动出现在这里。</Empty>}
          </section>
        </div>
        </>}
      </div>
      <MealDialog open={dialog === 'meal'} onClose={() => setDialog(null)} />
      <WorkoutLogger open={dialog === 'workout'} onClose={() => setDialog(null)} last={lastSeed(training.data?.sessions)} />
      <ProfileDialog open={dialog === 'profile'} onClose={() => setDialog(null)} profile={data.profile} targets={data.targets} invalidFields={data.invalidProfileFields} />
      <ImportDialog open={dialog === 'import'} onClose={() => setDialog(null)} sources={data.sources} />
      <QuickLogDialog kind={quick} onClose={() => setQuick(null)} />
      <ChatPanel open={chat !== null} onClose={() => setChat(null)} title="健康" context={{}} seed={chat || null} onApplied={() => void invalidate('/health', '/tasks')}
        suggestions={['今天健身房：卧推 4 组 8 个 60 公斤，深蹲 5 组 5 个 80 公斤', '我这周练得怎么样，负荷会不会太大？', '我想三个月练出薄肌，帮我定目标和训练饮食方案', '分析一下我最近的饮食、睡眠和运动', '每天早上 8 点根据我的睡眠和心率提醒我今天怎么练', '帮我记一下：午饭一碗牛肉面加卤蛋']} />
    </div>
  );
}
