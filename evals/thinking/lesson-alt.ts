/**
 * Live check for the rival cause in 每日复盘 (apps/server/src/routes/journal.ts): each lesson may carry `alt` (another
 * cause that also explains the mistake) and `tell` (what the next occurrence would show to tell them apart). Six
 * days, each with one clear mistake that has at least two plausible causes. Runs POST /api/journal/reflect on Haiku
 * 5.5 low through the Claude CLI provider, in an isolated throwaway database. For each day it prints why, alt, tell,
 * whether alt and tell survived settleLesson, and a crude check that tell names something observable (a number, a
 * time, or a concrete action verb). Totals: lessons produced, lessons with alt kept, alts dropped as duplicates, and
 * tells judged observable.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/thinking/lesson-alt.ts
 */
import { setupTestApp } from '../../tests/server/helpers.js';
import { settleLesson } from '../../apps/server/src/routes/journal.js';

interface Day {
  date: string;
  mistake: string;
  entries: { kind: 'note' | 'mood' | 'meal' | 'workout' | 'sleep' | 'money'; title: string; body: string }[];
}

const days: Day[] = [
  {
    date: '2026-11-02',
    mistake: '原定十一点前睡，实际凌晨一点才躺下',
    entries: [
      { kind: 'mood', title: '晚上', body: '九点半开始刷短视频，本来只想看五分钟，结果停不下来。' },
      { kind: 'meal', title: '晚饭', body: '七点吃的面，之后又喝了一杯黑咖啡，想着晚上还要看书。' },
      { kind: 'sleep', title: '入睡', body: '凌晨一点才躺下，躺着还想了很久工作的事，闹钟七点就响了。' },
    ],
  },
  {
    date: '2026-11-05',
    mistake: '本周预算 800 元，周三一天就花了 1200 元',
    entries: [
      { kind: 'money', title: '周三午饭', body: '同事约着去新开的日料，花了 260 元。' },
      { kind: 'money', title: '周三下午', body: '在购物 app 上看了一个耳机，犹豫后下单，价格 899 元。' },
      { kind: 'note', title: '周三晚上', body: '下班路上打车回家，车费 41 元。原本以为周三没什么花费。' },
    ],
  },
  {
    date: '2026-11-08',
    mistake: '计划的力量训练一次都没做，只拉伸了十分钟',
    entries: [
      { kind: 'note', title: '早上', body: '起床后觉得肩膀僵，想先拉伸一下，拉完已经快九点，就直接去上班了。' },
      { kind: 'mood', title: '中午', body: '会议拖到下午一点，饭吃得很晚，有点困。' },
      { kind: 'workout', title: '晚上', body: '下班很累，本来打算去健身房，躺在沙发上就不想动了。今天没有练。' },
    ],
  },
  {
    date: '2026-11-11',
    mistake: '周四的方案在周五下午五点前没有交，被领导追问',
    entries: [
      { kind: 'note', title: '周四', body: '上午以为方案可以下午再补，结果下午都在回复邮件和开会。' },
      { kind: 'mood', title: '周四晚上', body: '觉得数据还不全，想等财务的表格，就没有动笔写。' },
      { kind: 'note', title: '周五上午', body: '财务的表格九点半才发过来，想着还有半天，又去处理别的事了。' },
    ],
  },
  {
    date: '2026-11-14',
    mistake: '和室友为了卫生的事吵了一架，说了难听的话',
    entries: [
      { kind: 'mood', title: '晚上', body: '回家发现厨房又是一堆碗，心里一下子火了，直接冲他喊了出来。' },
      { kind: 'note', title: '同一天', body: '白天连续开了四个会，中午也没吃饭，状态很差。' },
      { kind: 'sleep', title: '前一晚', body: '前一晚只睡了五个小时，早上起来就觉得烦躁。' },
    ],
  },
  {
    date: '2026-11-18',
    mistake: '下单了一台 2999 元的相机，买之前说好要先等一周再决定',
    entries: [
      { kind: 'money', title: '晚上十点', body: '刷到一个评测视频，看完就想买，结果没等就下单了，2999 元。' },
      { kind: 'mood', title: '晚上', body: '最近工作压力大，心里有点烦，想找点让自己开心的事。' },
      { kind: 'note', title: '备注', body: '上次说过大额消费要先放购物车过夜。这次没有遵守，也没有记下当时的感受。' },
    ],
  },
];

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };

const t = await setupTestApp({ prefix: 'sunos_evallessonalt' });
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);
await t.db.query("INSERT INTO settings(key,value) VALUES ('models', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: model, features: {} })]);

// Keep the raw lesson the model returned, so the settleLesson decision can be reported per day.
const ai = t.ctx.ai as any;
const original = ai.generate.bind(ai);
let rawLesson: any = null;
ai.generate = async (request: any) => {
  const r = await original(request);
  rawLesson = (r.json ?? {}).lesson ?? null;
  return r;
};

const observable = (tell: string) => /\d|[０-９]|[一二三四五六七八九十百千]+[点元个次分钟小时天周]|记录|看|比较|试|设|放|关|写|列|拍/.test(tell);

interface Row {
  date: string;
  lessons: boolean;
  why?: string;
  alt?: string;
  tell?: string;
  rawAlt?: string;
  rawTell?: string;
  altKept: boolean;
  altDuplicate: boolean;
  tellObservable: boolean;
}
const rows: Row[] = [];

try {
  for (const d of days) {
    for (const e of d.entries) {
      await t.db.query('INSERT INTO journal_entries(entry_date,kind,title,body,data) VALUES ($1,$2,$3,$4,$5)', [d.date, e.kind, e.title, e.body, JSON.stringify({})]);
    }
    rawLesson = null;
    console.log(`\n=== ${d.date}: ${d.mistake} ===`);
    const res = await t.call('POST', '/api/journal/reflect', { date: d.date });
    if (res.status !== 200) {
      console.log(`status ${res.status}: ${res.raw.slice(0, 300)}`);
      rows.push({ date: d.date, lessons: false, altKept: false, altDuplicate: false, tellObservable: false });
      continue;
    }
    const stored = res.body.data?.lesson as { why: string; alt?: string; tell?: string } | undefined;
    const rawAlt = typeof rawLesson?.alt === 'string' ? rawLesson.alt.trim() : '';
    const rawTell = typeof rawLesson?.tell === 'string' ? rawLesson.tell.trim() : '';
    // Recheck the same raw lesson through settleLesson: it must agree with what the route stored.
    const settled = settleLesson(rawLesson);
    const altKept = Boolean(stored?.alt && stored?.tell);
    if (Boolean(settled?.alt) !== altKept) console.log('WARNING: settleLesson disagrees with the stored lesson');
    const altDuplicate = Boolean(rawAlt && rawTell && !altKept && stored);
    const tellObs = Boolean(stored?.tell && observable(stored.tell));
    rows.push({ date: d.date, lessons: Boolean(stored), why: stored?.why, alt: stored?.alt, tell: stored?.tell, rawAlt, rawTell, altKept, altDuplicate, tellObservable: tellObs });
    if (!stored) {
      console.log('lesson: none (model returned null or the rule was not actionable)');
      continue;
    }
    console.log(`why:  ${stored.why}`);
    console.log(`alt:  ${stored.alt ?? '(absent)'}`);
    console.log(`tell: ${stored.tell ?? '(absent)'}`);
    console.log(`raw alt/tell survived settleLesson: ${altKept ? 'yes' : 'no'}${altDuplicate ? ' (dropped as duplicate of why)' : ''}`);
    console.log(`tell observable (crude): ${tellObs ? 'yes' : 'no'}`);
  }
} finally {
  await t.close();
}

const produced = rows.filter((r) => r.lessons).length;
const kept = rows.filter((r) => r.altKept).length;
const dup = rows.filter((r) => r.altDuplicate).length;
const obs = rows.filter((r) => r.tellObservable).length;
console.log('\n=== totals ===');
console.log(`days: ${rows.length}`);
console.log(`lessons produced: ${produced}/${rows.length}`);
console.log(`lessons with alt kept: ${kept}/${produced}`);
console.log(`alts dropped as duplicates: ${dup}`);
console.log(`tells judged observable: ${obs}/${kept}`);
