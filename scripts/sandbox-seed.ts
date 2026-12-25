/** Demo data for the sandbox (scripts/sandbox.ts): written through the real API into an isolated test database. */
import type { TestApp } from '../tests/server/helpers.js';
import { addDays, today } from '../apps/server/src/http.js';

/** Demo data through the real API, so it has the same shape the app writes. */
export async function seedSandbox(t: TestApp) {
  const must = async (method: string, url: string, body?: unknown) => {
    const r = await t.call(method, url, body);
    if (r.status >= 300) throw new Error(`沙盒数据写入失败 ${method} ${url}：${r.status} ${r.raw.slice(0, 200)}`);
    return r.body;
  };
  await t.db.query("INSERT INTO providers(id,kind,name,location,models,enabled) VALUES ('claude-cli','claude_cli','Claude Code CLI','remote',$1,true) ON CONFLICT (id) DO UPDATE SET enabled=true", [JSON.stringify([{ id: 'claude-haiku-5-5' }])]);
  await t.db.query("INSERT INTO settings(key,value) VALUES ('models',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ default: { providerId: 'claude-cli', model: 'claude-haiku-5-5', effort: 'low' }, features: {} })]);

  const day = (n: number) => addDays(today(), -n);
  const spend = [['餐饮', 38], ['交通', 6], ['餐饮', 52], ['购物', 199], ['餐饮', 27], ['房租', 3200], ['娱乐', 88], ['餐饮', 45]] as const;
  for (let i = 0; i < 30; i++) {
    const [category, amount] = spend[i % spend.length];
    if (category !== '房租' || i === 5) await must('POST', '/api/journal', { date: day(i), kind: 'money', title: category, data: { amount, direction: 'spend', category } });
    if (i % 2 === 0) await must('POST', '/api/journal', { date: day(i), kind: 'workout', title: i % 4 ? '跑步' : '力量', data: { activity: i % 4 ? 'running' : 'strength', minutes: 30 + (i % 3) * 10, intensity: 3 } });
    // Today's sleep is left unrecorded so 「昨晚睡了…」 is a new entry, not a conflict with seeded data (plan 5.2).
    if (i > 0) await must('POST', '/api/journal', { date: day(i), kind: 'sleep', title: '睡眠', data: { hours: 6 + (i % 4) * 0.5, quality: 3 } });
  }
  await must('POST', '/api/journal', { date: day(0), kind: 'note', title: '今天的想法', body: '在考虑明年要不要从运营转去做数据分析。' });

  for (const [title, dueDate] of [['交季度报告', addDays(today(), 2)], ['预约体检', addDays(today(), 7)], ['读完《统计学习方法》第 3 章', undefined]] as const) {
    await must('POST', '/api/tasks', { title, ...(dueDate ? { dueDate } : {}) });
  }

  const mind = await must('POST', '/api/maps', { kind: 'mind', title: '转行数据分析', description: '从运营转数据分析需要补什么' });
  const mapId: string = mind.map.id, root: string = mind.nodes[0].id;
  {
    for (const [title, summary] of [['SQL', '查询、聚合、窗口函数'], ['统计基础', '假设检验、回归'], ['作品集', '两个完整的分析项目']]) {
      await t.db.query('INSERT INTO map_nodes(map_id,parent_id,kind,title,summary) VALUES ($1,$2,$3,$4,$5)', [mapId, root, 'idea', title, summary]);
    }
  }
  await must('POST', '/api/maps', { kind: 'knowledge', title: '机器学习入门', description: '监督学习、模型评估' });
  for (const templateId of ['daily-brief', 'weekly-review', 'health-insight']) await must('POST', '/api/workflows', { templateId });
}
