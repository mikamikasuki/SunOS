import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scoutTemplates } from '../../apps/server/src/workflows/scouts.js';
import { templates } from '../../apps/server/src/workflows/templates.js';
import { addDays, today } from '../../apps/server/src/http.js';
import { setupTestApp, waitForRun, type TestApp } from './helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await setupTestApp();
  await t.db.query("INSERT INTO health_metrics(metric,value,unit,day,recorded_at,source) VALUES ('steps',7000,'步',$1,now(),'manual')", [today()]);
  await t.db.query("INSERT INTO journal_entries(entry_date,kind,title,data) VALUES ($1,'meal','午饭',$2)", [today(), JSON.stringify({ kcal: 650, proteinG: 40, carbsG: 60, fatG: 22 })]);
}, 120_000);
afterAll(async () => { await t?.close(); });

const pos = { x: 0, y: 0 };
const N = (id: string, type: string, config: Record<string, unknown> = {}) => ({ id, type, name: id, position: pos, config });
const E = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, sourceHandle: null });

describe('workflow data source: health', () => {
  it('a data node reading health returns a targets line and one line per day', async () => {
    const put = await t.call('POST', '/api/workflows', {
      name: '健康数据读取', description: '', icon: 'radar', trigger: { type: 'manual' }, inputs: [], enabled: false,
      graph: { nodes: [N('trigger', 'trigger'), N('health', 'data', { source: 'health', days: 3 })], edges: [E('trigger', 'health')] },
    });
    expect(put.status).toBe(200);
    expect((await t.call('GET', `/api/workflows/${put.body.id}`)).body.issues).toEqual([]);
    const started = await t.call('POST', `/api/workflows/${put.body.id}/run`, {});
    expect(started.status).toBe(200);
    const run = await waitForRun(t, started.body.runId);
    expect(run.status).toBe('succeeded');
    const out = run.steps.find((s: any) => s.nodeId === 'health').output;
    expect(out.count).toBe(3);
    const lines = String(out.text).split('\n');
    expect(lines[0]).toMatch(/^目标：每日 \d+kcal、蛋白 \d+g、步数 \d+、睡眠 [\d.]+h、每周锻炼 150 分钟$/);
    expect(lines.slice(1)).toHaveLength(3);
    expect(lines.at(-1)).toContain(`${today()}：摄入 650kcal`);
    expect(lines.at(-1)).toContain('步数 7000');
  });
});

describe('health workflow templates', () => {
  it('health-insight and morning-health validate with zero issues', () => {
    for (const id of ['health-insight', 'morning-health']) {
      const tpl = templates.find((x) => x.id === id);
      expect(tpl, id).toBeTruthy();
      expect(t.ctx.engine.validate(tpl!.graph), id).toEqual([]);
    }
  });

  it('health templates read the health source and use the 健康 category', () => {
    for (const id of ['health-insight', 'morning-health']) {
      const tpl = templates.find((x) => x.id === id)!;
      const data = tpl.graph.nodes.find((n: any) => n.type === 'data') as any;
      expect(data.config.source).toBe('health');
      expect(tpl.category).toBe('健康');
    }
  });

  it('scout templates are eight, include options, and all validate', () => {
    expect(scoutTemplates).toHaveLength(8);
    const options = scoutTemplates.find((s) => s.id === 'options');
    expect(options).toMatchObject({ name: '方案调研', usesWeb: true });
    for (const tpl of scoutTemplates) expect(t.ctx.engine.validate(tpl.graph), tpl.id).toEqual([]);
  });

  it('the 健康 templates instantiate through the API', async () => {
    for (const id of ['health-insight', 'morning-health']) {
      const res = await t.call('POST', '/api/workflows', { templateId: id });
      expect(res.status).toBe(200);
      expect((await t.call('GET', `/api/workflows/${res.body.id}`)).body.issues).toEqual([]);
    }
  });
});
