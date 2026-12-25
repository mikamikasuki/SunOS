'use client';
import { KitTiles } from '@/features/tasks/kits';
import { BriefCard } from '@/features/brief/brief';
import { DailyTraining } from '@/features/training/daily';
import { GrowthCard } from '@/features/tasks/value';
import { ArrowRight, Brain, CalendarClock, Camera, CheckCircle2, HeartPulse, Hourglass, Inbox, Map as MapIcon, MessageSquare, NotebookPen, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Rings } from '@/components/charts';
import { MealDialog } from '@/features/health/dialogs';
import type { HealthDashboard } from '@/lib/types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { MapCard } from '@/features/maps/map-card';
import { MoodPicker } from '@/features/journal/mood';
import { QuickAdd } from '@/components/quick-add';
import { TaskRow } from '@/components/task-row';
import { Empty, Skeleton } from '@/components/ui/misc';
import { useApi } from '@/lib/api';
import { longDate, timeAgo } from '@/lib/format';
import type { Dashboard } from '@/lib/types';

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好';
}

const journalKindLabel: Record<string, string> = { note: '笔记', mood: '心情', meal: '饮食', workout: '运动', sleep: '睡眠', reflection: '复盘' };

function HealthCard() {
  const { data } = useApi<HealthDashboard>('/health/dashboard?days=7', { refreshInterval: 60000 });
  if (!data) return null;
  const t = data.today, g = data.targets;
  return (
    <section className="card">
      <div className="card-header"><h3><HeartPulse />健康</h3><Link href="/health" className="btn btn-ghost btn-sm">详情<ArrowRight /></Link></div>
      <div className="card-body">
        <Rings size={104} rings={[
          { key: 'kcal', label: '饮食', value: t.missingMealFields?.kcal ? null : t.kcalIn, max: g.kcal, color: 'var(--series-2)', display: t.kcalIn === null ? '热量未知' : t.missingMealFields?.kcal ? `已知 ${t.kcalIn} kcal，部分缺失` : `${t.kcalIn} kcal` },
          { key: 'steps', label: '步数', value: t.steps, max: g.steps, color: 'var(--series-1)', display: t.steps !== null ? `${t.steps.toLocaleString()}` : '—' },
          { key: 'exercise', label: '锻炼', value: t.missingWorkoutMinutes ? null : t.exerciseMin, max: g.exerciseMinWeek === null ? null : Math.round(g.exerciseMinWeek / 5), color: 'var(--series-3)', display: t.exerciseMin === null ? '时长未知' : `${t.missingWorkoutMinutes ? '已知 ' : ''}${t.exerciseMin} 分钟${t.missingWorkoutMinutes ? '，部分缺失' : ''}` },
          { key: 'sleep', label: '睡眠', value: t.missingSleepHours ? null : t.sleepHours, max: g.sleepHours, color: 'var(--series-7)', display: t.sleepHours == null ? '—' : `${t.missingSleepHours ? '已知 ' : ''}${t.sleepHours} 小时${t.missingSleepHours ? '，部分缺失' : ''}` },
        ]} />
        {data.report && <p className="tiny muted" style={{ marginTop: 10 }}>💡 {data.report.recommendations?.[0]?.title ?? data.report.headline}</p>}
      </div>
    </section>
  );
}

export default function TodayPage() {
  const router = useRouter();
  const { data: value } = useApi<{ total: number; counts: { compound: number } }>('/tasks/value?days=7');
  const { data, isLoading } = useApi<Dashboard>('/dashboard', { refreshInterval: 60000 });
  const [meal, setMeal] = useState(false);
  const overdue = data?.tasks.filter((t) => t.dueDate && t.dueDate < data.date) ?? [];
  const todays = data?.tasks.filter((t) => !t.dueDate || t.dueDate >= data.date) ?? [];

  return (
    <div className="page">
      <div className="page-inner">
        <div className="page-header today-header">
          <div>
            <p className="faint small">{data ? longDate(data.date) : ' '}</p>
            <h1>{greeting()}{data?.name ? `，${data.name}` : ''}</h1>
            {data?.profileNameInvalid && <p className="tiny muted">个人资料中的称呼格式无法读取，可到<Link href="/settings">设置</Link>中查看「个人资料」。</p>}
          </div>
          {data?.completed && (
            <div className="row gap-16 today-stats">
              <div><strong>{data.completed.today}</strong><span>今日完成</span></div>
              <div><strong>{data.completed.week}</strong><span>本周完成</span></div>
              {/* How much of the week's finished work builds something (复利), not only how much was finished. */}
              {value && value.total > 0 && <div><strong>{value.counts.compound}/{value.total}</strong><span>近 7 天复利</span></div>}
              <div><strong>{data.tasks.length}</strong><span>待处理</span></div>
            </div>
          )}
        </div>

        <div className="quick-actions">
          <button className="qa" onClick={() => setMeal(true)}><span className="qa-icon tone-amber"><Camera size={18} /></span><span><b>拍照记饮食</b><span>AI 识别热量与营养</span></span></button>
          <Link href="/maps?new=1" className="qa"><span className="qa-icon tone-blue"><Sparkles size={18} /></span><span><b>探索一个需求</b><span>学习、选择、计划、解决问题</span></span></Link>
          <Link href="/chat" className="qa"><span className="qa-icon tone-accent"><MessageSquare size={18} /></span><span><b>问 AI</b><span>它能帮你创建和修改一切</span></span></Link>
          <Link href="/health" className="qa"><span className="qa-icon tone-pink"><HeartPulse size={18} /></span><span><b>健康分析</b><span>饮食、运动、睡眠一览</span></span></Link>
        </div>
        <QuickAdd defaultDue={data?.date ?? null} placeholder="今天要做什么？回车添加（结尾写「明天」可改日期，!! 表示重要）" />

        <div className="today-grid">
          <div className="col gap-16">
            {/* What waits on the user across the app, so a paused run or an unapplied proposal is not forgotten. */}
            {data?.attention?.length ? (
              <section className="card attention-card">
                <div className="card-header"><h3><Hourglass />等你处理</h3><span className="tiny faint">{data.attention.length} 件</span></div>
                <div className="card-body list" style={{ paddingLeft: 6, paddingRight: 6 }}>
                  {data.attention.map((a, i) => (
                    <Link key={i} href={a.href} className="attention-row">
                      <span className={`attention-dot k-${a.kind}`} />
                      <span className="grow" style={{ minWidth: 0 }}><span className="small strong truncate" style={{ display: 'block' }}>{a.title}</span><span className="tiny muted">{a.detail}</span></span>
                      <ArrowRight size={14} className="faint" />
                    </Link>
                  ))}
                </div>
              </section>
            ) : null}
            <DailyTraining />
            <GrowthCard />
            <section className="card">
              <div className="card-header"><h3><CalendarClock />今天要做</h3><Link href="/tasks" className="btn btn-ghost btn-sm">全部待办<ArrowRight /></Link></div>
              <div className="home-kits"><KitTiles compact onOpenKits={() => router.push('/tasks?view=kits')} onOpenHabits={() => router.push('/tasks?view=habits')} onOpenDates={() => router.push('/tasks?view=dates')} /></div>
              <div className="card-body list" style={{ paddingLeft: 6, paddingRight: 6 }}>
                {isLoading && !data && [0, 1, 2].map((i) => <Skeleton key={i} height={34} style={{ margin: '4px 10px' }} />)}
                {data && !data.tasks.length && (
                  <Empty compact icon={<CheckCircle2 />} title="今天没有待办">可以在上面添加，或打开一张地图，把下一步加入待办。</Empty>
                )}
                {overdue.length > 0 && <div className="list-label" style={{ color: 'var(--red)' }}>已逾期 · {overdue.length}</div>}
                {overdue.map((t) => <TaskRow key={t.id} task={t} />)}
                {overdue.length > 0 && todays.length > 0 && <div className="list-label">今天</div>}
                {todays.map((t) => <TaskRow key={t.id} task={t} />)}
              </div>
            </section>

            {data && data.reviews.length > 0 && (
              <section className="card">
                <div className="card-header"><h3><Brain />今日复习 <span className="badge badge-accent">{data.reviews.length}</span></h3></div>
                <div className="card-body list" style={{ paddingLeft: 6, paddingRight: 6 }}>
                  {data.reviews.map((r) => (
                    <Link key={r.nodeId} href={`/maps/${r.mapId}?node=${r.nodeId}&review=1`} className="list-row">
                      <Brain size={16} style={{ color: 'var(--purple)' }} />
                      <span className="grow truncate">{r.title}</span>
                      <span className="tiny faint">{r.mapTitle}</span>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            <BriefCard />

            <section>
              <div className="section-title" style={{ marginTop: 8 }}>
                <h2 className="row"><MapIcon size={16} className="faint" />我的地图</h2>
                <Link href="/maps" className="btn btn-ghost btn-sm">全部<ArrowRight /></Link>
              </div>
              {data && !data.maps.length ? (
                <div className="card"><Empty icon={<Sparkles />} title="画出你的第一张地图" action={<Link href="/maps?new=1" className="btn btn-primary"><Sparkles />用 AI 生成</Link>}>
                  人生规划、学习路线或任何想法——说出目标，AI 帮你拆成可执行的地图。
                </Empty></div>
              ) : (
                <div className="tile-grid">{data?.maps.slice(0, 4).map((m) => <MapCard key={m.id} map={m} />)}</div>
              )}
            </section>
          </div>

          <div className="col gap-16">
            <HealthCard />
            <section className="card">
              <div className="card-header"><h3><NotebookPen />今日记录</h3><Link href="/journal" className="btn btn-ghost btn-sm">日记<ArrowRight /></Link></div>
              <div className="card-body col gap-12">
                <MoodPicker date={data?.date} entries={data?.journal ?? []} />
                {data?.journal.filter((j) => j.kind !== 'mood').slice(0, 4).map((j) => (
                  <Link key={j.id} href="/journal" className="journal-mini">
                    <span className="badge">{journalKindLabel[j.kind]}</span>
                    <span className="truncate grow">{j.title || j.body}</span>
                  </Link>
                ))}
              </div>
            </section>

            <section className="card">
              <div className="card-header"><h3><Inbox />收件箱</h3><Link href="/inbox" className="btn btn-ghost btn-sm">查看<ArrowRight /></Link></div>
              <div className="card-body list" style={{ paddingLeft: 6, paddingRight: 6 }}>
                {data && !data.inbox.length && <p className="faint small" style={{ padding: '4px 10px 8px' }}>没有未读消息。工作流的结果会出现在这里。</p>}
                {data?.inbox.map((i) => (
                  <Link key={i.id} href={`/inbox?id=${i.id}`} className="list-row">
                    <span className="dot" style={{ color: 'var(--accent)' }} />
                    <span className="grow truncate">{i.title}</span>
                    <span className="tiny faint">{timeAgo(i.createdAt)}</span>
                  </Link>
                ))}
              </div>
            </section>

            {/* The 「自动化」 list (name and next run time of each schedule) was removed 2026-11-15: a failed scheduled run
                already arrives in the inbox and a run waiting for an answer is in 「等你处理」, so the list changed no decision. */}
          </div>
        </div>
      </div>
      <MealDialog open={meal} onClose={() => setMeal(false)} />
    </div>
  );
}
