/** Workflow nodes for the deterministic tools: calculation, weighted comparison, extraction, citations and timelines. */
import { HttpError } from '../http.js';
import { buildTimeline, calc, compareOptions, extractFacts, formatCitations, parseVars, ToolError, withTimeout } from '../tools/index.js';
import { render, renderText } from './template.js';
import type { NodeType } from './types.js';

const o = (key: string, label: string, kind: 'text' | 'list' | 'number' | 'object' | 'boolean' = 'text') => ({ key, label, kind });

/** Template output can arrive as an array, an object or JSON text; anything else is a user-fixable input error. */
function asJson(value: unknown, what: string): any {
  if (typeof value !== 'string') return value;
  const s = value.trim();
  if (!s) return undefined;
  try { return JSON.parse(s); } catch { throw new HttpError(400, 'TOOL_BAD_INPUT', `${what}不是有效的列表或 JSON，请选择上一步输出的字段`); }
}

async function run<T>(fn: () => T) {
  try { return await withTimeout(fn); }
  catch (error) {
    if (error instanceof ToolError) throw new HttpError(400, error.code, error.message);
    throw error;
  }
}

const fmt = (n: number) => (Math.abs(n) >= 1e4 || Number.isInteger(n) ? n.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : String(Math.round(n * 1e6) / 1e6));

export function toolNodeTypes(): NodeType[] {
  return [
    {
      type: 'calc', label: '计算', description: '按算式精确计算，不经过 AI。支持 + - * / ^、百分号、万和亿，以及 pmt（月供）、fv、pv、cagr、sqrt、round 等函数；列表变量用 sum、avg、count 汇总。', category: 'logic', icon: 'calculator',
      fields: [
        { key: 'vars', label: '变量', type: 'textarea', placeholder: '每行一个，例如：\n本金=1000000\n月利率=3.5%/12\n期数=360' },
        { key: 'expressions', label: '要算什么', type: 'textarea', placeholder: '每行一个「名称=算式」，例如：\n月供=pmt(月利率, 期数, 本金)\n总利息=月供*期数-本金' },
      ],
      outputs: [o('values', '计算结果', 'object'), o('text', '结果（文字）')],
      run: async ({ node, scope }) => {
        const vars = await run(() => parseVars(renderText(node.config.vars, scope)));
        const lines = renderText(node.config.expressions, scope).split('\n').map((l) => l.trim()).filter(Boolean);
        if (!lines.length) throw new HttpError(400, 'CALC_EMPTY', '还没有填写要算什么');
        const values: Record<string, number> = {};
        const text: string[] = [];
        for (const [i, line] of lines.entries()) {
          const m = line.match(/^([^=]+?)\s*=\s*(.+)$/);
          const name = m ? m[1].trim() : `结果${i + 1}`;
          const expr = m ? m[2] : line;
          const v = await run(() => calc(expr, { ...vars, ...values })).catch((e: HttpError) => { throw new HttpError(400, e.code, `第 ${i + 1} 行「${line}」：${e.message}`); });
          values[name] = v;
          text.push(`${name} = ${fmt(v)}`);
        }
        return { output: { values, text: text.join('\n') } };
      },
    },
    {
      type: 'compare', label: '加权比较', description: '用评估维度和权重给几个方案打分排名，并指出哪个维度的权重变化会改变结论。分数可以来自 AI 的输出。', category: 'logic', icon: 'scale',
      fields: [
        { key: 'criteria', label: '评估维度', type: 'template', placeholder: '列表，每项含 name、weight，可选 higherIsBetter（越小越好时填 false）' },
        { key: 'options', label: '方案', type: 'template', placeholder: '列表，每项含 name 和 scores（维度名 → 分数）' },
      ],
      outputs: [o('winner', '得分最高的方案'), o('ranked', '排名', 'list'), o('sensitivity', '权重敏感性', 'list'), o('margin', '领先分差', 'number'), o('text', '比较结果（文字）')],
      run: async ({ node, scope }) => {
        const criteria = asJson(render(node.config.criteria, scope), '评估维度');
        const options = asJson(render(node.config.options, scope), '方案');
        const r = await run(() => compareOptions(criteria, options));
        const flips = r.sensitivity.filter((s) => s.flipsAt !== null).map((s) => `「${s.criterion}」的权重变为现在的 ${s.flipsAt} 倍时，${s.newWinner} 与 ${r.winner} 打平`);
        const text = `${r.ranked.map((x) => `${x.rank}. ${x.name}：${x.total} 分`).join('\n')}\n\n领先 ${r.margin} 分。${flips.length ? `\n${flips.join('；')}。` : '\n在常见的权重调整范围内，排名第一的方案不变。'}`;
        return { output: { ...r, text } };
      },
    },
    {
      type: 'extract', label: '提取数字和日期', description: '从文字里找出带单位的数字、百分比、日期和链接，方便核对或交给计算步骤。', category: 'data', icon: 'scan-text',
      fields: [{ key: 'text', label: '从哪段文字提取', type: 'template', placeholder: '例如：{{page.text}}' }],
      outputs: [o('numbers', '数字', 'list'), o('dates', '日期', 'list'), o('links', '链接', 'list'), o('percentages', '百分比', 'list'), o('text', '摘录（文字）')],
      run: async ({ node, scope }) => {
        const src = renderText(node.config.text, scope);
        if (!src.trim()) throw new HttpError(400, 'EXTRACT_EMPTY', '要提取的文字是空的，检查上一步是否有输出');
        const r = await run(() => extractFacts(src));
        const text = [...r.dates.map((d) => `${d.date}：${d.context}`), ...r.numbers.slice(0, 40).map((n) => `${n.raw}：${n.context}`)].join('\n');
        return { output: { ...r, text } };
      },
    },
    {
      type: 'cite', label: '整理引用', description: '给来源编号、去掉重复和跟踪参数、标出无效链接，生成可以直接贴进报告的参考文献。', category: 'logic', icon: 'quote',
      fields: [{ key: 'sources', label: '来源列表', type: 'template', placeholder: '例如：{{research.sources}}，每项含 title、url，可选 date' }],
      outputs: [o('markdown', '参考文献'), o('sources', '编号后的来源', 'list'), o('problems', '有问题的来源', 'list')],
      run: async ({ node, scope }) => {
        const sources = asJson(render(node.config.sources, scope), '来源列表') ?? [];
        const r = await run(() => formatCitations(sources));
        return { output: { ...r, text: r.markdown } };
      },
    },
    {
      type: 'timeline', label: '时间线', description: '把带日期的事件按时间排好，补齐格式并指出时间上的大断档。', category: 'logic', icon: 'gantt-chart',
      fields: [{ key: 'events', label: '事件列表', type: 'template', placeholder: '列表，每项含 date 和 title，可选 detail' }],
      outputs: [o('events', '排好序的事件', 'list'), o('gaps', '最大的断档', 'list'), o('text', '时间线（文字）')],
      run: async ({ node, scope }) => {
        const events = asJson(render(node.config.events, scope), '事件列表') ?? [];
        const r = await run(() => buildTimeline(events));
        const text = `${r.events.map((e) => `- ${e.date}　${e.title}${e.detail ? `：${e.detail}` : ''}`).join('\n')}${r.undated.length ? `\n\n日期不明：${r.undated.map((e) => e.title).join('、')}` : ''}`;
        return { output: { ...r, text } };
      },
    },
  ];
}
