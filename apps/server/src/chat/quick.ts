import { recordProposal, type Proposal } from './agent.js';
import { today } from '../http.js';

/**
 * Slash commands parsed without a model: 「/记账 35 午饭」, 「/待办 明天交报告」, 「/喝水 500」. A command that does
 * not parse returns null and the message goes to the assistant as usual, so a typo never loses the user's words.
 */
export interface QuickCommand { name: string; usage: string; example: string }

export const quickCommands: QuickCommand[] = [
  { name: '记账', usage: '/记账 金额 分类', example: '/记账 35 午饭' },
  { name: '存钱', usage: '/存钱 金额', example: '/存钱 2000' },
  { name: '定投', usage: '/定投 金额', example: '/定投 500' },
  { name: '待办', usage: '/待办 [今天|明天|后天|周五|3天后] 内容', example: '/待办 明天交周报' },
  { name: '喝水', usage: '/喝水 毫升', example: '/喝水 500' },
  { name: '运动', usage: '/运动 项目 分钟', example: '/运动 跑步 30' },
  { name: '睡眠', usage: '/睡眠 小时 [质量1-5]', example: '/睡眠 7.5 4' },
  // Handled in the chat route: runs the first-principles agent instead of a quick record.
  { name: '第一性原理', usage: '/第一性原理 问题（不写就分析上一个问题）', example: '/第一性原理 要不要辞职读全日制 MBA' },
  { name: '结构分析', usage: '/结构分析 话题（不写就分析上一个问题）：参与者、规则、成本曲线、资本和人群，推出谁受益谁受损', example: '/结构分析 AI 编程工具对初级程序员岗位的影响' },
];

const activities: Record<string, string> = { 跑步: 'running', 走路: 'walking', 散步: 'walking', 骑行: 'cycling', 骑车: 'cycling', 游泳: 'swimming', 力量: 'strength', 撸铁: 'strength', 健身: 'strength', hiit: 'hiit', HIIT: 'hiit', 瑜伽: 'yoga' };
const weekdays = '日一二三四五六';

/** 「今天」「明天」「后天」「周五」「3天后」 at the start of a task → days from today (周X is the next one, today included). */
function dueIn(text: string): { days?: number; rest: string } {
  const m = text.match(/^(今天|明天|后天|大后天|(?:周|星期)([一二三四五六日天])|(\d{1,3})\s*天后)\s*/);
  if (!m) return { rest: text };
  const rest = text.slice(m[0].length);
  if (m[3]) return { days: Number(m[3]), rest };
  if (m[2]) {
    const target = weekdays.indexOf(m[2] === '天' ? '日' : m[2]);
    const now = new Date(`${today()}T12:00:00Z`).getUTCDay();
    return { days: (target - now + 7) % 7, rest };
  }
  return { days: { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[m[1] as '今天'], rest };
}

const amount = (s: string | undefined) => { const n = Number(s); return Number.isFinite(n) && n > 0 ? n : null; };

export async function quickCommand(content: string): Promise<{ reply: string; proposals: Proposal[] } | null> {
  const m = content.trim().match(/^[/／]\s*(\S+)\s*([\s\S]*)$/);
  if (!m) return null;
  const [, name, arg] = m;
  const words = arg.trim().split(/\s+/).filter(Boolean);
  const make = async (kind: Parameters<typeof recordProposal>[0], title: string, args: Record<string, unknown>) => {
    try { return { reply: `我提议${title}，确认后生效。`, proposals: [await recordProposal(kind, title, args)] }; }
    catch { return null; }
  };
  switch (name) {
    case '记账': case '花了': {
      const value = amount(words[0]);
      if (!value) return null;
      const category = words.slice(1).join(' ');
      return make('log_money', `记一笔${category ? `${category}支出` : '支出'} ${value} 元`, { direction: 'spend', amount: value, category, title: category });
    }
    case '存钱': case '定投': {
      const value = amount(words[0]);
      if (!value) return null;
      return make('log_money', `记一笔${name} ${value} 元`, { direction: name === '存钱' ? 'save' : 'invest', amount: value, category: words.slice(1).join(' ') });
    }
    case '待办': {
      const { days, rest } = dueIn(arg.trim());
      const title = rest.trim();
      if (!title) return null;
      return make('add_tasks', `添加待办：${title}`, { items: [{ title, ...(days !== undefined ? { dueInDays: days } : {}) }], mapId: null });
    }
    case '喝水': {
      const ml = amount(words[0]?.replace(/ml|毫升$/i, ''));
      if (!ml || ml > 5000) return null;
      return make('log_health', `记录喝水 ${ml} 毫升`, { kind: 'water', data: { ml } });
    }
    case '运动': {
      const minutes = amount(words.find((w) => /^\d+(\.\d+)?(分钟|min)?$/.test(w))?.replace(/分钟|min/, ''));
      const label = words.filter((w) => !/^\d/.test(w)).join(' ');
      if (!minutes || !label) return null;
      return make('log_health', `记录运动：${label} ${minutes} 分钟`, { kind: 'workout', title: label, data: { activity: activities[label] ?? 'other', minutes, intensity: 3 } });
    }
    case '睡眠': case '睡觉': {
      const hours = amount(words[0]?.replace(/小时|h$/i, ''));
      const quality = Number(words[1]);
      if (!hours || hours > 24) return null;
      return make('log_health', `记录睡眠 ${hours} 小时`, { kind: 'sleep', data: { hours, ...(quality >= 1 && quality <= 5 ? { quality } : {}) } });
    }
    default:
      return null;
  }
}
