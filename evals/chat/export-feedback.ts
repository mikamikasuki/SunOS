/**
 * Turns 👎 chat replies into draft eval cases for evals/chat/scenarios.json. It reads the database named on the command
 * line (never a default), writes the drafts to the private eval output folder, and never edits the repository: the
 * questions are the user's own words, so review and rewrite them before adding any to scenarios.json.
 *
 *   node --import tsx evals/chat/export-feedback.ts <postgres-url> [days]
 */
import { join } from 'node:path';
import pg from 'pg';
import { evaluationOutputDirectory, writeEvaluationReport } from '../output.js';

const url = process.argv[2];
const days = Number(process.argv[3] ?? 30) || 30;
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
  console.error('用法：node --import tsx evals/chat/export-feedback.ts <数据库连接串> [最近几天]');
  process.exit(1);
}

// The app keeps its tables in the `app` schema (same search_path as apps/server/src/db.ts).
const client = new pg.Client({ connectionString: url, options: '-c search_path=app,public' });
await client.connect();
try {
  const { rows } = await client.query<{ id: string; reply: string; meta: any; question: string | null; created_at: string }>(`
    SELECT a.id, a.content AS reply, a.meta, a.created_at,
      (SELECT u.content FROM chat_messages u WHERE u.conversation_id=a.conversation_id AND u.role='user' AND u.created_at <= a.created_at ORDER BY u.created_at DESC LIMIT 1) AS question
    FROM chat_messages a
    WHERE a.role='assistant' AND a.meta->'feedback'->>'rating'='down' AND a.created_at > now() - ($1 || ' days')::interval
    ORDER BY a.created_at DESC`, [String(days)]);
  // Rated replies the user took back (重新生成 / 改一下问题) are kept in an archive.
  const archived = (await client.query<{ value: any }>("SELECT value FROM settings WHERE key='chat_feedback_archive'")).rows[0]?.value?.items ?? [];
  for (const item of archived) {
    if (item?.feedback?.rating === 'down' && Date.parse(item.at) > Date.now() - days * 86_400_000) rows.push({ id: '', reply: String(item.reply ?? ''), meta: { feedback: item.feedback }, question: String(item.question ?? ''), created_at: item.at });
  }
  const drafts = rows.filter((r) => r.question).map((r, i) => ({
    id: `feedback-${i + 1}`,
    tags: ['feedback'],
    messages: [r.question],
    expect: {},
    note: `👎 ${r.meta?.feedback?.reason ?? '（没写原因）'}；原回复开头：${r.reply.slice(0, 160)}`,
  }));
  const file = join(evaluationOutputDirectory(), `chat-feedback-drafts-${new Date().toISOString().slice(0, 10)}.json`);
  writeEvaluationReport(file, JSON.stringify({ note: '草稿：包含真实提问，加入 scenarios.json 前请改写成不含个人信息的说法，并补上 expect 断言', cases: drafts }, null, 2));
  console.log(`最近 ${days} 天 👎 ${rows.length} 条，草稿 ${drafts.length} 条：${file}`);
} finally {
  await client.end();
}
