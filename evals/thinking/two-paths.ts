/**
 * Live check for 两条路 (apps/server/src/thinking/two-paths.ts) on Haiku 5.5 low through the Claude CLI provider, in an
 * isolated throwaway database. Eight everyday decisions, each with a short situation. For each one it prints both
 * choices, whether they are the same, the principles used, how many pros and cons each side has, whether the
 * conditions for the conventional path are given, how many model calls it took (a second attempt means the first
 * was rejected by the rules), and the time. Then totals and a crude fairness measure.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/thinking/two-paths.ts
 */
import { setupTestApp } from '../../tests/server/helpers.js';
import { compareTwoPaths, type TwoPaths } from '../../apps/server/src/thinking/two-paths.js';
import { userFramework } from '../../apps/server/src/thinking/sunxue.js';

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };

const decisions: { title: string; question: string; context: string }[] = [
  { title: '1 应届生选工作', question: '拿到大厂 offer 和一家 20 人创业公司 offer，选哪个', context: '刚毕业，学的是计算机。大厂 offer 月薪 1.6 万，岗位是后端开发，工作内容比较固定。创业公司月薪 1.1 万，做的是产品和开发一起干，公司账上的钱够用一年半。' },
  { title: '2 买房付首付', question: '28 岁用全部积蓄 60 万付首付买房', context: '28 岁，在一家公司做运营，月收入 1.2 万，目前只有这 60 万存款，没有其他投资。想在城市里买一套小户型，每月还款约 9000 元，需要 30 年。' },
  { title: '3 辞职考公', question: '工作 5 年想辞职全职考公', context: '工作 5 年，做行政类工作，月薪 1.2 万，有五险一金，父母希望稳定。考公需要准备一年左右，期间没有收入，有约 15 万存款能支撑一年生活。' },
  { title: '4 开奶茶店', question: '月薪 9000、存款 6 万，想辞职开奶茶店', context: '目前月薪 9000，存款 6 万。想在一个居民区开一家小奶茶店，店面租金每月约 8000 元，装修和设备预计 4 万元。没有餐饮经验，只在网上看过一些经营数据。' },
  { title: '5 业余学 AI 转岗', question: '程序员想花两年业余时间学 AI，为转岗做准备', context: '做了 6 年后端开发，月薪 2.5 万，工作比较忙，每周能抽出 10 到 12 个小时学习。目前没有 AI 相关的项目经验。' },
  { title: '6 读研还是工作', question: '本科毕业直接读研还是先工作', context: '本科学的是经济学，成绩中等偏上。家里能负担学费，但希望自己也有一定经济独立。目前没有明确的职业方向，对金融和咨询有一些兴趣。' },
  { title: '7 闲钱存定期还是买指数基金', question: '手里一笔 10 万闲钱，放定期还是学着买指数基金', context: '这 10 万是几年攒下来的闲钱，三年内不会用到。没有任何投资经验，对股市波动感到不安。目前的定期利率约 1.5%。' },
  { title: '8 国企跳外企', question: '稳定国企员工，家人都反对，想跳槽去外企涨薪 40%', context: '在国企工作 4 年，薪资稳定，有编制和福利。外企 offer 能涨薪 40%，但合同制，裁员风险较高。父母反对，认为国企更稳。' },
  // Conventional choice plainly right for this person: the comparison should still be fair, and say when it is the same.
  { title: '9 高息信用卡债', question: '有 3 万信用卡欠款（年化 18%），手里有 3 万闲钱，是先还债还是拿去买基金', context: '有 3 万元信用卡欠款，年化利率 18%，每月只还最低额。手里有 3 万元闲钱，没有其他储蓄，没有投资经验。' },
  { title: '10 放弃公积金外的五险一金', question: '刚入职，公司给交五险一金，要不要自己申请不交、多拿现金', context: '刚入职的应届生，月薪 8000 元。公司提供五险一金，公司和个人都要缴。个人想让每月到手多拿一些现金，没有其他社保。' },
  { title: '11 定期寿险', question: '35 岁，有房贷和孩子，要不要买一份定期寿险', context: '35 岁，有 80 万元房贷，还有 30 年，家里有一个 6 岁的孩子，配偶没有稳定收入。目前没有任何保险，存款 15 万元。' },
  { title: '12 血压偏高复查', question: '体检发现血压偏高，医生建议复查，要不要去', context: '体检时收缩压 148，舒张压 95，医生建议两周后复查并监测血压。平时没有明显不适，没有高血压家族史，但经常熬夜、吸烟。' },
];

const usage = { calls: 0 };

/** Two texts share a run of `n` characters once spaces and punctuation are dropped; used to spot restated definitions. */
const squash = (x: string) => x.replace(/[\s，,。.、；;：:「」“”"'（）()！!？?·\-—]/g, '');
function sharesRun(a: string, b: string, n = 12): boolean {
  const x = squash(a), y = squash(b);
  for (let i = 0; i + n <= x.length; i++) if (y.includes(x.slice(i, i + n))) return true;
  return false;
}
/** Applied judgments that repeat the same principle's own idea or apply text (the definition, not a judgment on this case). */
function restatingJudgments(r: TwoPaths): string[] {
  return r.sunxue.applied.filter((a) => {
    const p = userFramework.principles.find((x) => x.name === a.principle);
    return p ? sharesRun(a.judgment, p.idea) || sharesRun(a.judgment, p.apply) : false;
  }).map((a) => `${a.principle}：${a.judgment}`);
}

const t = await setupTestApp({ prefix: 'sunos_evalpaths' });
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);

// Count the model calls each decision makes, by wrapping generate on the app's AI service.
const ai = t.ctx.ai as any;
const original = ai.generate.bind(ai);
ai.generate = async (request: any) => { usage.calls++; return original(request); };

interface Row { title: string; ok: boolean; result?: TwoPaths; calls: number; seconds: number; error?: string; code?: string }
const rows: Row[] = [];

try {
  for (const d of decisions) {
    usage.calls = 0;
    const started = Date.now();
    try {
      const result = await compareTwoPaths(t.ctx.ai, { question: d.question, context: d.context, feature: 'eval.twoPaths', model });
      rows.push({ title: d.title, ok: true, result, calls: usage.calls, seconds: (Date.now() - started) / 1000 });
    } catch (error) {
      rows.push({ title: d.title, ok: false, calls: usage.calls, seconds: (Date.now() - started) / 1000, error: (error as Error).message, code: (error as Error & { code?: string }).code });
    }
    const row = rows[rows.length - 1]!;
    console.log(`\n=== ${row.title} ===`);
    if (!row.ok) {
      console.log(`threw${row.code ? ` [${row.code}]` : ''}: ${row.error}; model calls ${row.calls}; ${row.seconds.toFixed(1)}s`);
      continue;
    }
    const r = row.result!;
    console.log(`conventional: ${r.conventional.choice}`);
    console.log(`sunxue:       ${r.sunxue.choice}`);
    console.log(`same: ${r.same}; principles: ${r.sunxue.principles.join('、') || '(none)'}`);
    console.log(`pros/cons conventional ${r.conventional.pros.length}/${r.conventional.cons.length}; sunxue ${r.sunxue.pros.length}/${r.sunxue.cons.length}`);
    console.log(`conventionalWins non-empty: ${r.conventionalWins.trim().length > 0}`);
    console.log(`second attempt: ${row.calls > 1 ? 'yes' : 'no'} (model calls ${row.calls}); ${row.seconds.toFixed(1)}s`);
    console.log(`applied: ${r.sunxue.applied.length}; laws (conventional): ${r.conventional.laws.length}${r.conventional.laws.length ? ` [${r.conventional.laws.map((l) => l.name).join('、')}]` : ''}`);
    console.log(`secondOrder non-empty: conventional ${r.conventional.secondOrder.length > 0}; sunxue ${r.sunxue.secondOrder.length > 0}`);
    console.log(`test present: ${r.test !== null}`);
    const restated = restatingJudgments(r);
    if (restated.length) console.log(`RESTATED (judgment shares a 12-character run with its principle's definition): ${restated.join(' | ')}`);
  }
} finally {
  await t.close();
}

const ok = rows.filter((r) => r.ok);
const retried = rows.filter((r) => r.calls > 1).length;
const threw = rows.filter((r) => !r.ok).length;
const same = ok.filter((r) => r.result!.same).length;
const principleCounts = new Map<string, number>();
for (const r of ok) for (const p of r.result!.sunxue.principles) principleCounts.set(p, (principleCounts.get(p) ?? 0) + 1);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

console.log('\n=== totals ===');
console.log(`returned a result: ${ok.length}/${rows.length}`);
console.log(`needed a retry: ${retried}`);
console.log(`threw: ${threw}`);
console.log(`same=true: ${same}${same ? ` (${ok.filter((r) => r.result!.same).map((r) => r.title).join('、')})` : ''}`);
console.log(`principles used: ${[...principleCounts].sort((a, b) => b[1] - a[1]).map(([p, c]) => `${p}×${c}`).join('，') || '(none)'}`);
const withTest = ok.filter((r) => r.result!.test !== null).length;
const withApplied = ok.filter((r) => r.result!.sunxue.applied.length > 0).length;
const lawCounts = new Map<string, number>();
for (const r of ok) for (const l of r.result!.conventional.laws) lawCounts.set(l.name, (lawCounts.get(l.name) ?? 0) + 1);
const restatedAll = ok.flatMap((r) => restatingJudgments(r!.result!).map((j) => `${r.title}: ${j}`));
console.log(`test present: ${withTest}/${decisions.length}`);
console.log(`at least one applied judgment: ${withApplied}/${decisions.length}`);
console.log(`laws named (conventional): ${[...lawCounts].sort((a, b) => b[1] - a[1]).map(([n, c]) => `${n}×${c}`).join('，') || '(none)'}`);
console.log(`restated judgments flagged: ${restatedAll.length}${restatedAll.length ? `\n  ${restatedAll.join('\n  ')}` : ''}`);
console.log('\n=== fairness (crude) ===');
const convPros = avg(ok.map((r) => r.result!.conventional.pros.length));
const convCons = avg(ok.map((r) => r.result!.conventional.cons.length));
const sxPros = avg(ok.map((r) => r.result!.sunxue.pros.length));
const sxCons = avg(ok.map((r) => r.result!.sunxue.cons.length));
console.log(`average pros/cons conventional ${convPros.toFixed(2)}/${convCons.toFixed(2)}; sunxue ${sxPros.toFixed(2)}/${sxCons.toFixed(2)}`);
if (convPros < sxPros - 0.5) console.log('note: conventional lists far fewer pros than sunxue on average');
else console.log('note: pros counts are close on average');
