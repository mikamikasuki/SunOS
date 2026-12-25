/**
 * Multi-turn check for the chat route (thinking/route-analysis.ts): a decision whose situation is missing gets a
 * clarifying question first; the answer in the same conversation should then complete the situation and attach the
 * 两条路 comparison. Three independent conversations, on Haiku 5.5 low in an isolated database seeded like the sandbox.
 *
 * For each run it prints whether the first reply asked a question, and then whether the second assistant message has
 * `twoPaths` and its `routed` field. If the first reply asked nothing, it prints the first reply's routed/twoPaths.
 *
 *   caffeinate -i node --env-file=.env --import tsx evals/chat/route-followup.ts
 */
import { setupTestApp } from '../../tests/server/helpers.js';
import { seedSandbox } from '../../scripts/sandbox-seed.js';

const model = { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' as const };
const first = '我想回老家发展，但又舍不得现在的工作，怎么选';
const second = '【补充信息】我 29 岁，在上海做设计，月薪 1.3 万，房租 5000；老家有个事业单位的岗位月薪 6000，父母希望我回去';

const t = await setupTestApp({ prefix: 'sunos_evalroute_followup' });
await seedSandbox(t);
await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);

try {
  for (let run = 1; run <= 3; run++) {
    const conv = await t.call('POST', '/api/chat/conversations', {});
    const r1 = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: first, model, execution: 'review' });
    if (r1.status !== 200) throw new Error(`HTTP ${r1.status} ${r1.raw.slice(0, 200)}`);
    const a1 = r1.body.assistant;
    const questions: string[] = (a1.ask?.questions ?? []).map((q: any) => q.label);
    const routed1 = JSON.stringify(a1.routed ?? null);
    if (!questions.length) {
      console.log(`run ${run}: first reply had no ask (questions: none); twoPaths ${a1.twoPaths ? 'yes' : 'no'}; routed ${routed1}`);
      continue;
    }
    const r2 = await t.call('POST', `/api/chat/conversations/${conv.body.id}/messages`, { content: second, model, execution: 'review' });
    if (r2.status !== 200) throw new Error(`HTTP ${r2.status} ${r2.raw.slice(0, 200)}`);
    const a2 = r2.body.assistant;
    console.log(`run ${run}: first reply asked [${questions.join('；')}]; second twoPaths ${a2.twoPaths ? 'yes' : 'no'}; second routed ${JSON.stringify(a2.routed ?? null)}`);
  }
} finally {
  await t.close();
}
process.exit(0);
