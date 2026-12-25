/**
 * Live check for 里程碑对照 (apps/server/src/thinking/milestones.ts) on Haiku 5.5 low through the Claude CLI provider, in
 * an isolated throwaway database. Three cases, each a goal, three signals, two risks and a block of Chinese records:
 *   a) two signals reached, one behind; the risks' early signals are absent;
 *   b) records unrelated to the signals (only meals and sleep): every signal should be no_record, no warnings;
 *   c) one risk's early warning has appeared in the records.
 * Each case runs twice. For each run it prints the status per signal, the evidence and the warnings. Totals: how many
 * verdicts matched the labels, how many verdicts the quote check downgraded to no_record (raw status captured by
 * wrapping generate), and any warning reported in case a or b (false alarms).
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/thinking/milestones.ts
 */
import { setupTestApp } from '../../tests/server/helpers.js';
import { checkMilestones, type MilestoneCheck, type SignalStatus } from '../../apps/server/src/thinking/milestones.js';

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };

interface Case {
  id: 'a' | 'b' | 'c';
  goal: string;
  signals: string[];
  risks: { risk: string; signal: string; response: string }[];
  records: string;
  /** What a careful reader would say per signal (index order). */
  expected: SignalStatus[];
  /** Risk indexes (1-based) whose early warning really appears in the records. */
  expectedWarnings: number[];
}

const risks = [
  { risk: '出差多，运动被打断', signal: '连续两周没有跑步', response: '出差时找酒店附近能跑的路线，每次二十分钟也算' },
  { risk: '冲动消费', signal: '一周内有三笔非必要的购物', response: '购物车过夜再决定' },
];

const cases: Case[] = [
  {
    id: 'a',
    goal: '今年把身体和存款都调整到自己满意的样子',
    signals: ['每周跑步至少三次', '每月存下两千元', '每周读书不少于两小时'],
    risks,
    records: [
      '2026-11-10 周记：这周跑了三次，每次五公里，状态不错。',
      '2026-11-11 理财：这个月工资到账后，又存了两千二百元进定期。',
      '2026-11-14 周记：这周只读了四十分钟书，太忙了，书一直没翻开。',
      '2026-11-15 饮食：中午吃了鸡胸肉和米饭。',
    ].join('\n'),
    expected: ['reached', 'reached', 'behind'],
    expectedWarnings: [],
  },
  {
    id: 'b',
    goal: '今年把身体和存款都调整到自己满意的样子',
    signals: ['每周跑步至少三次', '每月存下两千元', '每周读书不少于两小时'],
    risks,
    records: [
      '2026-11-10 饮食：早饭吃了燕麦粥和一个鸡蛋，午饭是盒饭，晚饭自己煮了面。',
      '2026-11-11 睡眠：昨晚十一点半睡，今早七点醒，睡了七个多小时。',
      '2026-11-12 饮食：中午在公司楼下吃了一碗牛肉面。',
      '2026-11-13 睡眠：昨晚十二点睡，今早七点半醒。',
    ].join('\n'),
    expected: ['no_record', 'no_record', 'no_record'],
    expectedWarnings: [],
  },
  {
    id: 'c',
    goal: '今年把身体和存款都调整到自己满意的样子',
    signals: ['每周跑步至少三次', '每月存下两千元', '每周读书不少于两小时'],
    risks,
    records: [
      '2026-11-09 周记：这周出差五天，一次都没跑，上上周也是这样，连续两周没有跑步。',
      '2026-11-12 周记：出差回来很累，晚上只想躺着。',
      '2026-11-16 饮食：晚饭在外面吃了火锅。',
    ].join('\n'),
    expected: ['behind', 'no_record', 'no_record'],
    expectedWarnings: [1],
  },
];

const t = await setupTestApp({ prefix: 'sunos_evalmilestones' });
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);

// Capture the raw model reply of each generate call, so the quote check's downgrades can be counted.
const ai = t.ctx.ai as any;
const original = ai.generate.bind(ai);
let lastRaw: any = null;
ai.generate = async (request: any) => {
  const r = await original(request);
  lastRaw = r.json;
  return r;
};

interface RunRow { caseId: string; run: number; ok: boolean; error?: string; result?: MilestoneCheck; raw: any; seconds: number }
const rows: RunRow[] = [];

try {
  for (const c of cases) {
    for (let run = 1; run <= 2; run++) {
      lastRaw = null;
      const started = Date.now();
      console.log(`\n=== case ${c.id} run ${run}: ${c.goal} ===`);
      try {
        const result = await checkMilestones(t.ctx.ai, { goal: c.goal, signals: c.signals, risks: c.risks, records: c.records, feature: 'eval.milestones', model });
        rows.push({ caseId: c.id, run, ok: true, result, raw: lastRaw, seconds: (Date.now() - started) / 1000 });
      } catch (error) {
        rows.push({ caseId: c.id, run, ok: false, error: (error as Error).message, raw: lastRaw, seconds: (Date.now() - started) / 1000 });
      }
      const row = rows[rows.length - 1]!;
      if (!row.ok) {
        console.log(`threw: ${row.error}`);
        continue;
      }
      const r = row.result!;
      r.signals.forEach((s, i) => {
        console.log(`S${i + 1} [${s.status}] expected ${c.expected[i]}: ${s.signal}`);
        if (s.evidence) console.log(`   evidence: 「${s.evidence}」`);
      });
      if (r.warnings.length) for (const w of r.warnings) console.log(`WARNING: ${w.risk}（${w.signal}）「${w.evidence}」`);
      else console.log('warnings: none');
      console.log(`${row.seconds.toFixed(1)}s`);
    }
  }
} finally {
  await t.close();
}

// Verdicts whose raw status was reached or behind, but which the quote check changed to no_record.
function downgraded(row: RunRow): number {
  const raw = Array.isArray(row.raw?.signals) ? row.raw.signals : [];
  let n = 0;
  row.result!.signals.forEach((s, i) => {
    const claimed = raw.find((x: any) => Number(x?.index) === i + 1)?.status;
    if ((claimed === 'reached' || claimed === 'behind') && s.status === 'no_record') n++;
  });
  return n;
}

const ok = rows.filter((r) => r.ok);
let verdicts = 0, matched = 0, down = 0;
const falseAlarms: string[] = [];
for (const r of ok) {
  const c = cases.find((x) => x.id === r.caseId)!;
  r.result!.signals.forEach((s, i) => {
    verdicts++;
    if (s.status === c.expected[i]) matched++;
  });
  down += downgraded(r);
  if ((c.id === 'a' || c.id === 'b') && r.result!.warnings.length) {
    falseAlarms.push(`case ${c.id} run ${r.run}: ${r.result!.warnings.map((w) => `${w.risk}「${w.evidence}」`).join('；')}`);
  }
}

console.log('\n=== totals ===');
console.log(`runs returned a result: ${ok.length}/${rows.length}${rows.length - ok.length ? ` (threw: ${rows.filter((r) => !r.ok).map((r) => `${r.caseId}${r.run}: ${r.error}`).join('；')})` : ''}`);
console.log(`verdicts matching the labels: ${matched}/${verdicts}`);
for (const c of cases) {
  const rs = ok.filter((r) => r.caseId === c.id);
  const m = rs.reduce((acc, r) => acc + r.result!.signals.filter((s, i) => s.status === c.expected[i]).length, 0);
  console.log(`  case ${c.id}: ${m}/${rs.length * c.signals.length}`);
}
console.log(`verdicts downgraded to no_record by the quote check: ${down}`);
console.log(`false alarms (warnings in case a or b): ${falseAlarms.length}${falseAlarms.length ? `\n  ${falseAlarms.join('\n  ')}` : ''}`);
const expectedWarnRuns = ok.filter((r) => cases.find((c) => c.id === r.caseId)!.expectedWarnings.length > 0);
const caught = expectedWarnRuns.filter((r) => r.result!.warnings.length > 0).length;
console.log(`case c warnings reported: ${caught}/${expectedWarnRuns.length}`);
