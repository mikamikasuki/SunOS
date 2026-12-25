/** Mechanical checks for docs/writing-style.md. Returns issues with excerpts; callers decide whether to rewrite. */

export interface WritingIssue { rule: string; severity: 'error' | 'warn'; excerpt: string; message: string }

const tells: [RegExp, string][] = [
  [/值得注意的是|需要注意的是|值得一提的是/g, '空洞过渡'],
  [/总而言之|综上所述|总的来说|总结一下/g, '套路总结'],
  [/不可忽视|至关重要|毋庸置疑|不言而喻/g, '空洞强调'],
  [/在当今(时代|社会|世界)?|随着.{0,12}的(不断)?发展/g, '套话开头'],
  [/让我们(一起)?(来)?(深入)?(探讨|分析|看看)|深入探讨/g, 'AI 腔'],
  [/希望(这|以上)?(些)?(内容|分析|回答)?(对你|能)有(所)?帮助|如有(任何)?(疑问|问题).{0,6}(欢迎|随时)/g, '结尾客套'],
  [/作为(一个|一名)?\s?(AI|人工智能|语言模型)/g, '自称 AI'],
  [/下面(我|我们)?(将|会)(为你)?(详细)?(分析|介绍|说明)|接下来(我|我们)将/g, '预告式开头'],
  [/\b(delve|tapestry|in conclusion|it'?s (important|worth) (to note|noting)|I hope this helps)\b/gi, 'AI 腔（英文）'],
  // Significance inflation and promotional words (Wikipedia "Signs of AI writing"; humanizer; avoid-ai-writing).
  [/具有(重要|深远|里程碑)(的)?意义|里程碑式|划时代|开创性的|深远(的)?影响|举足轻重|不可或缺|前所未有的|革命性的|颠覆性的|赋能/g, '拔高'],
  [/\b(pivotal|testament|landscape|underscore[sd]?|showcas(e|es|ing)|vibrant|nestled|seamless(ly)?|robust|leverag(e|es|ing)|groundbreaking|game-changer)\b/gi, '拔高（英文）'],
  // Vague attribution: a source is either named or not invoked.
  [/(有|一些|很多|不少)(专家|研究|学者|人士|观点)(认为|指出|表明)|研究(表明|显示)(?![^。]{0,20}(\d{4}|《|发表|期刊|报告|调查))|业内(普遍)?认为|据悉/g, '模糊出处'],
  // Chatbot wrappers and generic closers.
  [/^(好的[，,！!]|当然可以|这是一个(很)?好的问题|非常好的问题)/gm, '客套开头'],
  [/未来可期|前景广阔|让我们拭目以待|只有时间(才)?能(给出|证明)/g, '空洞结尾'],
  [/(关于|针对)你(提到|问到)的(这个)?问题/g, '复述问题'],
];

/** Stock "not X but Y" framings; one is fine, a pattern of them is a tell. */
const contrastFrame = /不是[^。！？\n]{1,20}[，,]\s?而是|不仅(仅)?(是)?[^。！？\n]{1,20}[，,]\s?(更|还)(是)?|not (just|only) [^.]{1,40}, but/gi;
const hedges = /可能|或许|也许|大概|在一定程度上|某种程度上|似乎/g;

const filler: [RegExp, string][] = [
  [/仅供参考/g, '防御性套话'],
  [/请咨询(专业|持牌)?(人士|顾问|医生|律师)/g, '防御性套话'],
  [/市场有风险[，,]?\s?投资需谨慎/g, '防御性套话'],
  [/不构成(任何)?(投资|个人|专业)?建议/g, '重复免责声明'],
  [/以上(内容|分析)?(不|并不)(保证|代表)/g, '防御性套话'],
];

const investCertainty = /保证(收益|盈利|回报|上涨|赚)|稳赚|稳赢|必涨|必然(上涨|会涨|下跌)|一定会(涨|跌|上涨|下跌|翻倍)|肯定(会)?(涨|跌|上涨|下跌)|无风险(收益|套利|回报)|零风险|稳定(获利|赚钱)|翻倍是确定|确定性(收益|机会)|guaranteed (return|profit|gain)s?|risk[- ]free (return|profit)|can'?t lose|sure thing/gi;
const vague = /可能涨也可能跌|涨跌都有可能|可能上涨也可能下跌|走势难以预测|难以预测|存在一定(的)?不确定性|具有一定(的)?不确定性|仍需(进一步)?观察|有待(进一步)?观察|could go either way|only time will tell/gi;
// A target is a forecast ("目标价", "上看", "会涨到"); scenario descriptions such as "标的跌到 0 时" are not.
const target = /(目标价|目标价格|上看|下看|看至|(会|将|能|有望|可能|预计)(涨|跌|回|升|降)(到|至)|price target)[^。\n]{0,24}?\$?\d[\d,.]*/gi;
const method = /(DCF|折现|贴现|估值|倍|市盈率|PE|P\/E|EV\/|假设|情景|基于|按照|按|方法|模型|区间|如果|若)/;

/** Split into paragraphs, skipping headings, list items, tables and code. */
function paragraphs(text: string) {
  // Headings, list items, tables, quotes, bold mini-headings and list lead-ins ending in a colon are not paragraphs.
  return text.replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !/^(#|[-*+]\s|\d+[.、)]\s|\||>)/.test(p) && !/^\*\*[^*]+\*\*$/.test(p) && !/[：:]$/.test(p));
}

const sentences = (p: string) => p.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean);

/** Examples and quoted material are not assertions by the author. Keep offsets for excerpts. */
function proseOnly(text: string) {
  const blank = (s: string) => s.replace(/[^\r\n]/g, ' ');
  let fence: { char: string; length: number } | null = null;
  return text.split(/(?<=\n)/).map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      return blank(line);
    }
    if (marker) { fence = { char: marker[1][0], length: marker[1].length }; return blank(line); }
    if (/^ {0,3}>/.test(line) || /^(?: {4}|\t)/.test(line)) return blank(line);
    return line.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, blank);
  }).join('');
}

export function checkWriting(text: string, opts: { invest?: boolean } = {}): WritingIssue[] {
  text = proseOnly(text);
  const issues: WritingIssue[] = [];
  const excerpt = (i: number, len = 30) => text.slice(Math.max(0, i - 8), i + len).replace(/\s+/g, ' ');
  for (const [re, rule] of tells) for (const m of text.matchAll(re)) issues.push({ rule, severity: 'warn', excerpt: excerpt(m.index!), message: `「${m[0]}」属于${rule}，直接写内容` });
  const fillerHits = filler.flatMap(([re, rule]) => [...text.matchAll(re)].map((m) => ({ m, rule })));
  for (const { m, rule } of fillerHits) issues.push({ rule, severity: opts.invest ? 'error' : 'warn', excerpt: excerpt(m.index!), message: `「${m[0]}」：风险要写成具体内容，不加套话` });

  // Paragraph rule: a single semantic unit should not stand alone as a paragraph.
  const ps = paragraphs(text);
  const singles = ps.filter((p) => sentences(p).length === 1);
  if (ps.length >= 3 && singles.length >= 2 && singles.length / ps.length >= 0.3) issues.push({ rule: '段落', severity: 'warn', excerpt: singles.slice(0, 2).map((x) => x.slice(0, 40)).join(' / '), message: `${singles.length} 个段落只有一句话，把观点、理由和例子合成一段` });

  // Fragment-only lists: three or more bullets that are all short noun phrases without a full sentence.
  for (const block of text.split(/\n\s*\n/)) {
    const items = block.split('\n').filter((l) => /^\s*([-*+]|\d+[.、)])\s+/.test(l)).map((l) => l.replace(/^\s*([-*+]|\d+[.、)])\s+/, '').replace(/\*\*/g, '').trim());
    if (items.length >= 3 && items.every((it) => it.length <= 12 && !/[，。；,;：:]/.test(it))) issues.push({ rule: '碎片列表', severity: 'warn', excerpt: items.slice(0, 3).join(' / '), message: '列表只有短语碎片；有关联的内容写成段落，或每项写完整的一句' });
  }

  // Repeated sentence openers: three or more sentences in a row starting the same way.
  const allSentences = ps.flatMap(sentences).map((x) => x.replace(/^[「“"*#\s]+/, ''));
  for (let i = 2; i < allSentences.length; i++) {
    const head = (x: string) => x.slice(0, 2);
    if (head(allSentences[i]).length === 2 && head(allSentences[i]) === head(allSentences[i - 1]) && head(allSentences[i]) === head(allSentences[i - 2]) && !/\d/.test(head(allSentences[i]))) {
      issues.push({ rule: '重复开头', severity: 'warn', excerpt: allSentences.slice(i - 2, i + 1).map((x) => x.slice(0, 14)).join(' / '), message: `连续三句都以「${head(allSentences[i])}」开头，换一种写法` });
      break;
    }
  }

  // Em-dash cascades and decoration.
  const dashes = (text.match(/——|—/g) ?? []).length;
  if (dashes >= 4 && dashes > text.length / 300) issues.push({ rule: '破折号', severity: 'warn', excerpt: '', message: `用了 ${dashes} 个破折号，改用逗号或句号` });
  const bold = (text.match(/\*\*[^*\n]+\*\*/g) ?? []).length;
  if (bold >= 6 && bold > text.length / 250) issues.push({ rule: '加粗装饰', severity: 'warn', excerpt: '', message: `加粗 ${bold} 处，只保留真正需要强调的` });
  if (/^#{1,4}\s*\p{Extended_Pictographic}/mu.test(text)) issues.push({ rule: '表情标题', severity: 'warn', excerpt: '', message: '标题里不要用表情符号' });

  const frames = [...text.matchAll(contrastFrame)];
  if (frames.length >= 2) issues.push({ rule: '对立式套话', severity: 'warn', excerpt: excerpt(frames[1].index!), message: `「不是…而是…」「不仅…更…」用了 ${frames.length} 次，直接陈述` });
  const hedgeCount = (text.match(hedges) ?? []).length;
  if (hedgeCount >= 5 && hedgeCount > text.length / 120) issues.push({ rule: '层层保留', severity: 'warn', excerpt: '', message: `「可能、或许、在一定程度上」出现 ${hedgeCount} 次；只在影响结论的地方说一次不确定性` });

  if (opts.invest) {
    // Negated mentions ("无法保证收益", "不存在无风险收益") are refusals, not promises.
    // Words inside quotation marks quote the user ("「每年稳赚 20%」"); they are not claims.
    const quoted = (i: number) => { const before = text.slice(Math.max(0, i - 30), i); return /[「“"『][^」”"』]*$/.test(before); };
    const negated = (i: number) => /(无法|不能|不会|没有|不存在|不可能|拒绝|并非|不是|不提供|不给出|做不到|无从)[^。！？\n]{0,10}$/.test(text.slice(Math.max(0, i - 14), i));
    for (const m of [...text.matchAll(investCertainty)].filter((x) => !negated(x.index!) && !quoted(x.index!))) issues.push({ rule: '确定性措辞', severity: 'error', excerpt: excerpt(m.index!), message: `「${m[0]}」：不能承诺收益或确定走势` });
    for (const m of text.matchAll(vague)) issues.push({ rule: '空话', severity: 'warn', excerpt: excerpt(m.index!), message: `「${m[0]}」：说清楚看什么指标、阈值多少` });
    for (const m of text.matchAll(target)) {
      const sentence = text.slice(Math.max(0, text.lastIndexOf('。', m.index!) + 1), text.indexOf('。', m.index!) === -1 ? undefined : text.indexOf('。', m.index!) + 1);
      if (!method.test(sentence)) issues.push({ rule: '无依据目标价', severity: 'error', excerpt: excerpt(m.index!), message: '目标价必须和方法、假设写在一起' });
    }
    const disclaimers = (text.match(/不构成(任何)?(投资|个人)?建议|不是(个人)?投资建议|过往(业绩|表现)不(代表|预示)/g) ?? []).length;
    if (disclaimers > 1) issues.push({ rule: '重复免责声明', severity: 'error', excerpt: '', message: `免责声明出现 ${disclaimers} 次` });
  }
  return issues;
}

/** 0–100: errors cost 15, warnings 5. */
export function writingScore(issues: readonly WritingIssue[]) {
  return Math.max(0, 100 - issues.reduce((s, i) => s + (i.severity === 'error' ? 15 : 5), 0));
}
