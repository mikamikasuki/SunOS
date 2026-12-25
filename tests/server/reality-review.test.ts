import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';
import { realityEvidenceText, reviewWithReality } from '../../apps/server/src/research/reality-review.js';
import type { RealityReport } from '../../apps/server/src/research/reality.js';

// The reality review rewrites a drafted map's nodes with the field research; the model is stubbed.
let t: TestApp;
beforeAll(async () => { t = await setupTestApp(); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

const report: RealityReport = {
  asOf: '2026-11-05', question: '统计硕士应届生做数据科学', firstPrinciples: '入门数据岗的供给远大于需求。',
  beliefs: [{ belief: '转数据分析更容易找工作', verdict: '不成立', reality: '入门数据岗投递比高于初级开发。', evidence: [{ platform: 'Hacker News', date: '2026-05', point: '初级 DS 岗约 900 人/岗' }] }],
  markets: [{ option: '数据科学', demand: '初级岗少', competition: '约 900 人/岗', trend: '收缩', verdict: '更难', source: 'Hacker News' }],
  signals: [{ metric: '初级 DS 岗投递数', value: '约 900 人/岗', source: 'Hacker News 评论', date: '2026-05' }],
  voices: [{ platform: '一亩三分地', gist: '数据岗面试轮次更多', stance: '反对' }],
  implications: ['先拿分析岗'], caveats: ['发帖者多为求职受挫者'], searched: { platforms: ['Hacker News'], queries: [], hnComments: 3 },
};

describe('reality review', () => {
  it('drops rewrites that would show internal node references', async () => {
    const map = (await t.db.query("INSERT INTO maps(kind,title,description) VALUES ('life','m','') RETURNING id")).rows[0].id;
    const root = (await t.db.query("INSERT INTO map_nodes(map_id,title,summary,position) VALUES ($1,'根','',0) RETURNING id", [map])).rows[0].id;
    await t.db.query("INSERT INTO map_nodes(map_id,parent_id,title,summary,position) VALUES ($1,$2,'简历','原内容',1)", [map, root]);
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer({ revisions: [{ ref: 'n1', assumption: 'a', verdict: '不成立', evidence: 'e', meaning: 'm', summary: '先看 n26 的结果再改。' }] }) as any);
    const r = await reviewWithReality(t.db, t.ctx.ai, map, report, 'b');
    spy.mockRestore();
    expect(r.revised).toBe(0);
    expect((await t.db.query("SELECT summary FROM map_nodes WHERE map_id=$1 AND title='简历'", [map])).rows[0].summary).toBe('原内容');
  });

  it('does not write supply-only easiness or undisclosed course-seller data into nodes', async () => {
    const map = (await t.db.query("INSERT INTO maps(kind,title,description) VALUES ('life','m2','') RETURNING id")).rows[0].id;
    const root = (await t.db.query("INSERT INTO map_nodes(map_id,title,summary,position) VALUES ($1,'根','',0) RETURNING id", [map])).rows[0].id;
    await t.db.query("INSERT INTO map_nodes(map_id,parent_id,title,summary,position) VALUES ($1,$2,'拿分析岗 offer','原内容一',1), ($1,$2,'选方向','原内容二',2)", [map, root]);
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockResolvedValue(answer({ revisions: [
      { ref: 'n1', assumption: '分析岗好进', verdict: '部分成立', evidence: '365 Data Science，LinkedIn 约 1000 条职位', meaning: 'm', summary: '数据分析岗位是较容易的入口，约 39.3% 的数据分析岗位为入门级。' },
      { ref: 'n2', assumption: 'x', verdict: '部分成立', evidence: '365 Data Science 2026', meaning: 'm', summary: '数据科学岗中硕士要求占 31.4%，所以先投分析岗。' },
    ] }) as any);
    const r = await reviewWithReality(t.db, t.ctx.ai, map, report, 'b');
    spy.mockRestore();
    expect(r.revised).toBe(0);
    const left = (await t.db.query('SELECT summary FROM map_nodes WHERE map_id=$1 AND parent_id IS NOT NULL ORDER BY position', [map])).rows.map((x: any) => x.summary);
    expect(left).toEqual(['原内容一', '原内容二']);
  });

  it('passes the evidence behind each verdict and the voices, not only the verdicts', () => {
    const text = realityEvidenceText(report);
    expect(text).toContain('初级 DS 岗约 900 人/岗（Hacker News，2026-05）');
    expect(text).toContain('[反对] 数据岗面试轮次更多（一亩三分地）');
  });

  it('rewrites nodes whose assumption the research contradicts, keeps the original, and skips nodes edited meanwhile', async () => {
    const map = (await t.db.query("INSERT INTO maps(kind,title,description) VALUES ('life','数据科学求职','') RETURNING id")).rows[0].id;
    const root = (await t.db.query("INSERT INTO map_nodes(map_id,title,summary,position) VALUES ($1,'根','',0) RETURNING id", [map])).rows[0].id;
    const ids: string[] = [];
    for (const [i, [title, summary]] of [['转数据分析', '数据分析岗门槛低、好找工作，先转过去。'], ['刷题', '每天刷两道题。'], ['作品集', '做一个项目。']].entries()) {
      ids.push((await t.db.query('INSERT INTO map_nodes(map_id,parent_id,title,summary,position) VALUES ($1,$2,$3,$4,$5) RETURNING id', [map, root, title, summary, i + 1])).rows[0].id);
    }
    const seen: any[] = [];
    const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
      seen.push(req);
      // The user edits 作品集 while the review runs: that node must not be overwritten.
      await t.db.query("UPDATE map_nodes SET summary='用户改过的内容' WHERE id=$1", [ids[2]]);
      return answer({ revisions: [
        { ref: 'n1', assumption: '数据分析岗好找工作', verdict: '不成立', evidence: '初级 DS 岗约 900 人/岗（Hacker News，2026-05）', meaning: '入门岗被大量同背景的人挤占，背景相近不等于好找。', summary: '数据分析岗并不比初级开发好进：2026 年 5 月的帖子里初级岗约 900 人/岗。先把投递对准有业务数据的公司……' },
        { ref: 'n3', assumption: '项目就够', verdict: '部分成立', evidence: 'x', meaning: 'y', summary: '新内容' },
        { ref: 'n99', assumption: '不存在的节点', verdict: '成立', evidence: '', meaning: '', summary: '不应写入' },
        { ref: 'n2', assumption: '刷题有用', verdict: '证据不足', evidence: '', meaning: '', summary: '这需要验证。' },
      ] }) as any;
    });
    const r = await reviewWithReality(t.db, t.ctx.ai, map, report, '用户的目标：做数据科学家');
    spy.mockRestore();
    expect(seen[0].prompt).toContain('[n1] 转数据分析');
    expect(seen[0].prompt).toContain('真实世界调研');
    expect(r.revised).toBe(1);
    const nodes = (await t.db.query('SELECT title, summary, data FROM map_nodes WHERE map_id=$1 ORDER BY position', [map])).rows;
    const byTitle = Object.fromEntries(nodes.map((n: any) => [n.title, n]));
    expect(byTitle['转数据分析'].summary).toContain('约 900 人/岗');
    expect(byTitle['转数据分析'].data.realityReview).toMatchObject({ before: '数据分析岗门槛低、好找工作，先转过去。', verdict: '不成立', asOf: '2026-11-05' });
    expect(byTitle['刷题'].summary).toBe('每天刷两道题。');
    const unverified = (await t.db.query("SELECT meta->'realityReview'->'unverified' AS u FROM maps WHERE id=$1", [map])).rows[0].u;
    expect(unverified.map((x: any) => x.title)).toEqual(['刷题']);
    expect(byTitle['作品集'].summary).toBe('用户改过的内容');
    const meta = (await t.db.query("SELECT meta->'realityReview' AS review FROM maps WHERE id=$1", [map])).rows[0].review;
    expect(meta.revisions.map((x: any) => x.title)).toContain('转数据分析');
  });
});
