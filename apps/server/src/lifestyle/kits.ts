/**
 * 生活模块: switchable kits that turn popular Chinese-internet routines into repeating to-dos and journal records.
 * 薄肌、喝大水、睡大觉 come from the October 2026 "极简养生三件套" trend; 黄毛 is 孙宇晨's "不装、不等、不解释，直接把事办了"
 * (see docs/lifestyle-kits.md). Everything here is deterministic: the plan a kit creates, repeat dates, streaks,
 * deadline time zones and the money converter. AI features live in the routes.
 */

import { HttpError, isCalendarDate } from '../http.js';

export type Every = 'day' | 'week' | 'month' | 'year';
export interface Repeat { every: Every; interval?: number; weekdays?: number[] }
export interface PlannedTask { title: string; notes?: string; kind: 'habit' | 'todo'; repeat: Repeat | null; meta: Record<string, unknown>; startOffset?: number }

export interface Exercise { id: string; label: string; dose: string; minutes: number; activity: string }
export const exercises: Exercise[] = [
  { id: 'pushup', label: '俯卧撑', dose: '3 组 × 12 个', minutes: 8, activity: 'strength' },
  { id: 'squat', label: '深蹲', dose: '3 组 × 15 个', minutes: 8, activity: 'strength' },
  { id: 'plank', label: '平板支撑', dose: '3 组 × 45 秒', minutes: 5, activity: 'strength' },
  { id: 'pullup', label: '引体向上', dose: '4 组，力竭前停', minutes: 10, activity: 'strength' },
  { id: 'lunge', label: '弓步蹲', dose: '3 组 × 每侧 10 个', minutes: 8, activity: 'strength' },
  { id: 'jumprope', label: '跳绳', dose: '1000 个，分 5 组', minutes: 12, activity: 'hiit' },
  { id: 'run', label: '慢跑', dose: '5 公里，能说话的配速', minutes: 35, activity: 'running' },
  { id: 'boxing', label: '搏击 / 沙袋', dose: '6 回合 × 2 分钟', minutes: 20, activity: 'hiit' },
  { id: 'hiit', label: 'HIIT', dose: '20 分钟，40 秒做 20 秒歇', minutes: 20, activity: 'hiit' },
  { id: 'stretch', label: '拉伸', dose: '10 分钟，睡前做', minutes: 10, activity: 'yoga' },
];

export interface KitField { key: string; label: string; type: 'number' | 'text' | 'time' | 'weekdays' | 'exercises' | 'select' | 'list'; default: unknown; options?: { value: string; label: string }[]; help?: string; min?: number; max?: number }
export interface Kit { id: string; label: string; tagline: string; origin: string; fields: KitField[]; plan: (config: Record<string, any>) => PlannedTask[] }

const weekdayLabel = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const days = (ws: number[]) => (ws.length === 7 ? '每天' : ws.map((w) => weekdayLabel[w]).join('、'));

export const kits: Kit[] = [
  {
    id: 'boji', label: '薄肌', tagline: '穿衣显瘦、脱衣有肉：自己挑动作，按天打卡，完成自动记进日记',
    origin: '「薄肌」：不追大块头，追低体脂和线条；孙学三件套之一（身体资产）',
    fields: [
      { key: 'exercises', label: '动作', type: 'exercises', default: ['pushup', 'squat', 'plank'] },
      { key: 'weekdays', label: '哪几天练', type: 'weekdays', default: [1, 3, 5] },
    ],
    plan: (c) => {
      const ws = (c.weekdays as number[])?.length ? c.weekdays : [1, 3, 5];
      return (c.exercises as string[]).map((id) => exercises.find((e) => e.id === id)).filter(Boolean).map((e) => ({
        title: `薄肌 · ${e!.label} ${e!.dose}`, kind: 'habit' as const, repeat: { every: 'week' as const, weekdays: ws },
        notes: `${days(ws)}。动作做标准比做得多重要，最后两个做到吃力但不变形。`,
        meta: { exercise: e!.id, minutes: e!.minutes, activity: e!.activity, logWorkout: true },
      }));
    },
  },
  {
    id: 'dashui', label: '喝大水', tagline: '用一大瓶白水换掉奶茶和含糖饮料，每天喝够目标量自动打卡',
    origin: '「喝大水」：随身带 1.5–2 升的大瓶水；医生提醒心肾功能不全的人要按医嘱控制饮水',
    fields: [{ key: 'goalMl', label: '每天喝多少（毫升）', type: 'number', default: 2000, min: 500, max: 4000, help: '常见建议是每公斤体重 30–35 毫升' }],
    plan: (c) => [{ title: `喝大水 ${c.goalMl} ml`, kind: 'habit', repeat: { every: 'day' }, notes: '在「今天」页点 +250 / +500 记一杯，喝够自动打勾。', meta: { waterGoal: Number(c.goalMl) } }],
  },
  {
    id: 'dajiao', label: '睡大觉', tagline: '定一个上床时间，睡够小时数，不报复性熬夜',
    origin: '「睡大觉」：早睡、睡够 8 小时、不熬夜补觉；把睡眠当本金而不是成本',
    fields: [
      { key: 'bedtime', label: '几点前上床', type: 'time', default: '22:30' },
      { key: 'hours', label: '睡几个小时', type: 'number', default: 8, min: 6, max: 10 },
    ],
    plan: (c) => [
      { title: `睡大觉：${c.bedtime} 前上床，睡够 ${c.hours} 小时`, kind: 'habit', repeat: { every: 'day' }, notes: '睡前一小时放下手机，第二天在日记里记一下睡了多久。', meta: { bedtime: c.bedtime, hours: Number(c.hours) } },
    ],
  },
  {
    id: 'sam', label: '去山姆买菜', tagline: '每周一张采购清单：高蛋白、耐放、适合减脂和备餐',
    origin: '山姆会员店的大包装适合一周备餐；清单可以让 AI 按你的饮食目标重写',
    fields: [
      { key: 'weekday', label: '哪天去', type: 'select', default: '6', options: weekdayLabel.map((l, i) => ({ value: String(i), label: l })) },
      { key: 'items', label: '清单', type: 'list', default: ['鸡胸肉', '牛排或牛腱', '三文鱼', '鸡蛋', '希腊酸奶', '西兰花', '蓝莓', '燕麦', '坚果（小包装）', '大桶饮用水'] },
    ],
    plan: (c) => [{
      title: '去山姆买菜', kind: 'todo', repeat: { every: 'week', weekdays: [Number(c.weekday)] },
      notes: (c.items as string[]).map((i) => `- [ ] ${i}`).join('\n'), meta: { shopping: true },
    }],
  },
  {
    id: 'dingtou', label: '定投计划', tagline: '按周或按月提醒定投，完成后记一笔，累计投了多少一目了然',
    origin: '定投是按固定节奏买入的纪律；这里只做提醒和记账，不连接任何账户、不下单',
    fields: [
      { key: 'amount', label: '每次金额（元）', type: 'number', default: 500, min: 1, max: 10_000_000 },
      { key: 'target', label: '投什么', type: 'text', default: '宽基指数基金' },
      { key: 'every', label: '频率', type: 'select', default: 'month', options: [{ value: 'week', label: '每周' }, { value: 'month', label: '每月' }] },
    ],
    plan: (c) => [{ title: `定投 ${c.amount} 元：${c.target}`, kind: 'habit', repeat: { every: c.every === 'week' ? 'week' : 'month', ...(c.every === 'week' ? { weekdays: [1] } : {}) }, notes: '只是提醒：在你自己的账户里操作，完成后打勾会记一笔「定投」。', meta: { invest: Number(c.amount), target: c.target } }],
  },
  {
    id: 'ai', label: '坚持用 AI', tagline: '每天用 AI 解决一件真事，而不是只聊天',
    origin: '对谈里「孙学 + 薄肌 + 黄毛 + AI」被当作年轻人的版本答案；关键是用在真问题上',
    fields: [],
    plan: () => [{ title: '今天用 AI 解决一件真事', kind: 'habit', repeat: { every: 'day' }, notes: '例子：让 AI 改一版简历、把一篇论文讲成三段话、写一个自动化脚本、对一个决定做事前验证。', meta: {} }],
  },
  {
    id: 'jianzhi', label: '减脂计划', tagline: '每周一称重，配合喝大水和薄肌，热量目标按健康档案计算',
    origin: '减脂看的是长期热量缺口和蛋白质，不靠极端节食；每周减 0.5–1% 体重比较稳',
    fields: [
      { key: 'targetKg', label: '目标体重（公斤）', type: 'number', default: 65, min: 30, max: 200 },
      { key: 'weeks', label: '计划几周', type: 'number', default: 12, min: 2, max: 104 },
    ],
    plan: (c) => [
      { title: `减脂：周一早上空腹称重（目标 ${c.targetKg} kg）`, kind: 'habit', repeat: { every: 'week', weekdays: [1] }, notes: '起床、上完厕所、穿同样的衣服再称，记进健康页。看四周的趋势，不看一天的波动。', meta: { weighIn: true, targetKg: Number(c.targetKg), weeks: Number(c.weeks) } },
    ],
  },
];

export const kitById = (id: string) => kits.find((k) => k.id === id);

export function defaultConfig(kit: Kit) {
  return Object.fromEntries(kit.fields.map((f) => [f.key, f.default]));
}

/** Validates a kit config against its fields; unknown keys are dropped, bad values are user-fixable errors. */
export function cleanConfig(kit: Kit, input: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const f of kit.fields) {
    const v = input[f.key] ?? f.default;
    if (f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) errors.push(`「${f.label}」需要在 ${f.min}–${f.max} 之间`);
      out[f.key] = n;
    } else if (f.type === 'time') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) errors.push(`「${f.label}」的格式是 22:30`);
      out[f.key] = String(v);
    } else if (f.type === 'weekdays') {
      const ws = [...new Set((Array.isArray(v) ? v : []).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort();
      if (!ws.length) errors.push(`「${f.label}」至少选一天`);
      out[f.key] = ws;
    } else if (f.type === 'exercises') {
      const ids = (Array.isArray(v) ? v : []).map(String).filter((id) => exercises.some((e) => e.id === id));
      if (!ids.length) errors.push(`「${f.label}」至少选一个`);
      out[f.key] = [...new Set(ids)];
    } else if (f.type === 'select') {
      if (!f.options!.some((o) => o.value === String(v))) errors.push(`「${f.label}」的选项不对`);
      out[f.key] = String(v);
    } else if (f.type === 'list') {
      out[f.key] = (Array.isArray(v) ? v : String(v).split('\n')).map((x) => String(x).trim()).filter(Boolean);
    } else out[f.key] = String(v ?? '').slice(0, 100);
  }
  return { config: out, errors };
}

// ---------- dates ----------

const pad = (n: number) => String(n).padStart(2, '0');
export const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = (s: string) => new Date(`${s}T00:00:00Z`);
const addDays = (s: string, n: number) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const daysBetween = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000);

/** The month version clamps to the last day (Jan 31 → Feb 28) and keeps the anchor day afterwards. */
function addMonths(s: string, n: number, anchorDay: number) {
  const d = parse(s);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m, Math.min(anchorDay, last))));
}

/** First occurrence strictly after `after` (or on/after it when `inclusive`), following the repeat rule from `anchor`. */
export function nextDate(repeat: Repeat, anchor: string, after: string, inclusive = false) {
  const step = Math.max(1, repeat.interval ?? 1);
  const ok = (d: string) => (inclusive ? d >= after : d > after);
  if (repeat.every === 'day') {
    let gap = daysBetween(anchor, after);
    let n = gap < 0 ? 0 : Math.floor(gap / step) * step;
    let d = addDays(anchor, n);
    while (!ok(d)) { n += step; d = addDays(anchor, n); }
    return d;
  }
  if (repeat.every === 'week') {
    const ws = repeat.weekdays?.length ? repeat.weekdays : [parse(anchor).getUTCDay()];
    let d = inclusive ? after : addDays(after, 1);
    if (d < anchor) d = anchor;
    for (let i = 0; i < 7 * step * 2 + 7; i++, d = addDays(d, 1)) {
      const weeks = Math.floor(daysBetween(anchor, d) / 7);
      if (ws.includes(parse(d).getUTCDay()) && weeks % step === 0) return d;
    }
    return d;
  }
  const anchorDay = parse(anchor).getUTCDate();
  const months = repeat.every === 'year' ? 12 * step : step;
  let n = 0, d = anchor;
  while (!ok(d)) { n += months; d = addMonths(anchor, n, anchorDay); }
  return d;
}

/** Days together, the next anniversary and the next round-number milestone (100 天、520 天、1000 天…). */
export function anniversary(since: string, today: string) {
  const together = daysBetween(since, today) + 1;
  const next = nextDate({ every: 'year' }, since, today, true);
  const years = Math.round(daysBetween(since, next) / 365.25);
  const marks = [100, 200, 300, 365, 500, 520, 666, 888, 999, 1000, 1314, 1500, 2000, 2500, 3000, 3650, 5000, 5200, 10000];
  const mark = marks.find((m) => m >= together) ?? Math.ceil(together / 1000) * 1000;
  return { together, nextAnniversary: next, inDays: daysBetween(today, next), years, milestone: { day: mark, date: addDays(since, mark - 1), inDays: mark - together } };
}

// ---------- deadlines ----------

/** UTC offsets in minutes for the zones conference and exam notices use. AoE (Anywhere on Earth) is UTC−12. */
export const zones: Record<string, number> = { AoE: -720, UTC: 0, GMT: 0, PST: -480, PDT: -420, EST: -300, EDT: -240, CET: 60, CEST: 120, BST: 60, 'UTC+8': 480, 北京时间: 480, 'China Standard Time': 480, 'Central Standard Time': -360, JST: 540, KST: 540, AEST: 600, AEDT: 660, IST: 330 };

/** Converts a deadline given in another zone to the user's local date and time (default UTC+8). */
export function localDeadline(date: string, time: string | undefined, zone: string | undefined, localOffset = 480) {
  if (!isCalendarDate(date)) throw new HttpError(400, 'DEADLINE_DATE', `截止日期「${date}」不是有效日历日期`);
  const t = time?.trim() || '23:59';
  if (!/^\d{1,2}:\d{2}$/.test(t)) throw new HttpError(400, 'DEADLINE_TIME', `截止时间「${t}」格式应为HH:MM`);
  const [h, min] = t.split(':').map(Number);
  if (h > 23 || min > 59) throw new HttpError(400, 'DEADLINE_TIME', `截止时间「${t}」超出有效时钟范围`);
  const z = zone?.trim() ?? '';
  const m = /^UTC([+-]\d{1,2})(?::?(\d{2}))?$/i.exec(z);
  if (m && (Math.abs(Number(m[1])) > 14 || Number(m[2] ?? 0) > 59 || (Math.abs(Number(m[1])) === 14 && Number(m[2] ?? 0)))) throw new HttpError(400, 'DEADLINE_ZONE', 'UTC时区偏移无效');
  if (z && !Object.hasOwn(zones, z) && !m) return { date, time: t, zone: z, shifted: false, unresolved: true, warning: `${z}的含义未确定，保留原文日期与时间，尚未换算` };
  const offset = Object.hasOwn(zones, z) ? zones[z] : m ? Number(m[1]) * 60 + (m[1].startsWith('-') ? -1 : 1) * Number(m[2] ?? 0) : localOffset;
  const utc = Date.parse(`${date}T${pad(h)}:${pad(min)}:00Z`) - offset * 60_000;
  const local = new Date(utc + localOffset * 60_000);
  return { date: iso(local), time: `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`, zone: z || '本地', shifted: iso(local) !== date, unresolved: false, warning: undefined };
}

// ---------- money ----------

export interface PriceRef { id: string; label: string; unit: string; price: number; note: string }
/** Reference prices in CNY, mainland China list prices or typical spend as of 2026-10; users can edit them. */
export const defaultPrices: PriceRef[] = [
  { id: 'iphone', label: 'iPhone 17 Pro', unit: '部', price: 8999, note: '国行 256GB 起售价' },
  { id: 'tesla', label: '特斯拉 Model 3', unit: '辆', price: 235500, note: '国内后驱版指导价' },
  { id: 'teslaY', label: '特斯拉 Model Y', unit: '辆', price: 263500, note: '国内后驱版指导价' },
  { id: 'sam', label: '山姆采购', unit: '次', price: 600, note: '一家人一周的常见花费' },
  { id: 'samCard', label: '山姆会员卡', unit: '张', price: 260, note: '普通会员年费' },
  { id: 'milktea', label: '奶茶', unit: '杯', price: 18, note: '常见中杯价格' },
  { id: 'water', label: '大瓶水（5 升）', unit: '桶', price: 10, note: '超市常见价格' },
];

export function convertMoney(amount: number, prices: PriceRef[] = defaultPrices) {
  return prices.filter((p) => p.price > 0).flatMap((p) => {
    const count = amount / p.price;
    return Number.isFinite(count) ? [{ ...p, count: count > Number.MAX_VALUE / 10 ? count : Math.floor(count * 10) / 10 }] : [];
  });
}
