'use client';
import { CalendarCheck } from 'lucide-react';
import type { HealthDashboard, HealthDay } from '@/lib/types';

type Mark = 'hit' | 'miss' | 'none';
interface Habit { key: string; label: string; marks: Mark[]; note: string }

/**
 * The last seven days as habits: on how many days sleep, water and steps reached the target, how many minutes of
 * exercise against the weekly goal, and on how many days meals were logged. Then the one habit to fix first.
 * 孙学：身体是基础设施，像职业选手一样每天重复训练; consistency matters more than any single day's score.
 * Not recorded is shown apart from missed: an empty day is not a zero.
 */
export function WeekBase({ data }: { data: HealthDashboard }) {
  const days: HealthDay[] = [...data.days].sort((a, b) => a.date.localeCompare(b.date)).slice(-7);
  if (days.length < 3) return null;
  const t = data.targets;
  const mark = (value: number | null | undefined, target: number | null | undefined): Mark => value == null ? 'none' : target && value >= target ? 'hit' : 'miss';
  const habits: Habit[] = [];
  if (t.sleepHours) habits.push({ key: 'sleep', label: '睡够时间', marks: days.map((d) => mark(d.sleepHours, t.sleepHours)), note: `目标 ${t.sleepHours} 小时` });
  if (t.exerciseMinWeek) {
    const minutes = days.reduce((s, d) => s + (d.exerciseMin ?? 0), 0);
    habits.push({ key: 'exercise', label: '运动', marks: days.map((d) => (d.exerciseMin == null ? 'none' : d.exerciseMin > 0 ? 'hit' : 'miss')), note: `${minutes} / ${t.exerciseMinWeek} 分钟` });
  }
  if (t.waterMl) habits.push({ key: 'water', label: '喝够水', marks: days.map((d) => mark(d.waterMl, t.waterMl)), note: `目标 ${t.waterMl} 毫升` });
  if (t.steps && days.some((d) => d.steps != null)) habits.push({ key: 'steps', label: '步数', marks: days.map((d) => mark(d.steps, t.steps)), note: `目标 ${t.steps} 步` });
  habits.push({ key: 'meals', label: '记录饮食', marks: days.map((d) => (d.meals > 0 ? 'hit' : 'none')), note: '有记录才知道吃得对不对' });
  const count = (h: Habit, m: Mark) => h.marks.filter((x) => x === m).length;
  // The focus: the weakest habit that has data (a known problem comes before a missing record), then the habits that
  // are mostly not recorded, since without data there is nothing to judge.
  const weakest = [...habits].filter((h) => count(h, 'none') < 4).sort((a, b) => count(a, 'hit') - count(b, 'hit'))[0];
  const unrecorded = habits.filter((h) => count(h, 'none') >= 4).map((h) => `「${h.label}」`);
  const focus = weakest && count(weakest, 'hit') < 5
    ? `先补「${weakest.label}」：7 天里只有 ${count(weakest, 'hit')} 天做到。一次只改一项，比同时改很多项更容易坚持。`
    : weakest ? '有记录的几项都稳住了，保持节奏就好。' : '';
  const missing = unrecorded.length ? `${unrecorded.join('、')}这 7 天大多没有记录，先记下来，才知道要不要改。` : '';
  const weekday = (date: string) => '日一二三四五六'[new Date(`${date}T00:00:00`).getDay()];
  return (
    <section className="card card-pad week-base" style={{ marginTop: 14 }}>
      <h3 className="sec-h"><CalendarCheck size={16} />最近 7 天的基本盘</h3>
      <div className="week-base-grid" role="table" aria-label="最近 7 天各项是否做到">
        <div role="row" className="wb-row wb-head"><span role="columnheader" />{days.map((d) => <span role="columnheader" key={d.date} className="tiny faint">{weekday(d.date)}</span>)}<span role="columnheader" /></div>
        {habits.map((h) => (
          <div role="row" key={h.key} className="wb-row">
            <span role="rowheader" className="small strong">{h.label}</span>
            {h.marks.map((m, i) => <span role="cell" key={i} className={`wb-dot wb-${m}`} title={`${days[i].date} ${m === 'hit' ? '做到' : m === 'miss' ? '没做到' : '没记录'}`} aria-label={m === 'hit' ? '做到' : m === 'miss' ? '没做到' : '没记录'} />)}
            <span role="cell" className="tiny muted wb-note">{count(h, 'hit')}/7 · {h.note}</span>
          </div>
        ))}
      </div>
      <div className="row gap-12 tiny faint" style={{ marginTop: 6 }}><span><i className="wb-dot wb-hit" /> 做到</span><span><i className="wb-dot wb-miss" /> 没做到</span><span><i className="wb-dot wb-none" /> 没记录</span></div>
      {focus && <p className="small" style={{ marginTop: 10 }}><b>这周的重点：</b>{focus}</p>}
      {missing && <p className="small muted" style={{ marginTop: 4 }}>{missing}</p>}
    </section>
  );
}
