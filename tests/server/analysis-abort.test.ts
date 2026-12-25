import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupTestApp, type TestApp } from './helpers.js';

// A failed chat reply stops the deeper analysis it started (routes/chat.ts, startAnalysis). The model is stubbed:
// the first chat output asks for a two_paths analysis and a lookup, so the reply makes a second chat call; that call
// fails (or succeeds). The comparison call records whether its signal was aborted. No real model calls; the database
// is an isolated throwaway.

let t: TestApp;
beforeAll(async () => { t = await setupTestApp({ prefix: 'sunos_test_analysis_abort' }); }, 120_000);
afterAll(async () => { vi.restoreAllMocks(); await t?.close(); });

const answer = (json: unknown) => ({ text: JSON.stringify(json), json, usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, model: { providerId: 'fake', model: 'm', effort: null }, durationMs: 1 });

/** The call a schema belongs to (same rules as route-analysis.test.ts). */
function kindOf(req: any): string {
  const p = req.schema?.properties ?? {};
  if (p.conventional) return 'two_paths';
  if (p.elements) return 'map';
  if (p.shifts) return 'shifts';
  if (p.reply) return 'reply';
  if (req.schema?.required?.includes('checks')) return 'laws';
  if (req.schema?.required?.includes('situationKnown')) return 'route';
  return 'other';
}

const fairPaths = () => ({
  conventional: {
    choice: '进大厂做后端开发', why: '工作稳定，身边的人都这么选', outcome: '三年后成为中级工程师，薪资稳步上涨',
    horizon: '3 年', pros: ['收入稳定', '有成熟的培养体系'], cons: ['成长速度可能较慢'], evidence: [],
  },
  sunxue: {
    choice: '去创业公司做产品开发', why: '按非对称竞争和长期复利的原则', outcome: '一年内积累出可复用的完整项目经历',
    horizon: '1-2 年', pros: ['成长快', '接触完整业务'], cons: ['收入不稳定', '公司可能倒闭'], evidence: [],
    principles: ['非对称竞争', '长期复利主义'],
  },
  same: false,
  difference: '对成长速度和风险承受力的判断不同',
  conventionalWins: '如果近期需要稳定现金流还房贷或学费，大厂更好',
  firstStep: '本周找两位创业公司的人聊一聊，看他们的真实工作内容',
});

const TOPIC = '毕业后进大厂还是去创业公司，两份 offer 都在手上';
const QUESTION = '毕业后进大厂还是去创业公司，两份 offer 都在手上，我该怎么选？';
const REPLY = '我的看法是先去创业公司试一年，但要看你的存款。';

/** First chat output: the reply, a two_paths analysis and one lookup, so respond makes a second chat call. */
const firstOutput = () => ({ reply: REPLY, proposals: [], lookups: [{ type: 'tasks', ref: '' }], analysis: { kind: 'two_paths', topic: TOPIC, reason: '两条路都有具体代价' } });
/** Same reply without a lookup: respond finishes in one chat call. */
const singleOutput = () => ({ reply: REPLY, proposals: [], lookups: [], analysis: { kind: 'two_paths', topic: TOPIC, reason: '两条路都有具体代价' } });

/**
 * Runs one message with the model stubbed.
 * - `failSecondChat`: the second chat call rejects with an Error (after the comparison call has started).
 * - The comparison call waits until its signal aborts, or 3 s pass, and records `signal.aborted` at that point.
 */
async function send(opts: { failSecondChat: boolean; firstChat?: () => unknown }) {
  const calls: string[] = [];
  let chatCalls = 0;
  let comparisonSignal: AbortSignal | undefined;
  let comparisonStarted!: () => void;
  const started = new Promise<void>((resolve) => { comparisonStarted = resolve; });
  let releaseComparison: (() => void) | undefined;

  const spy = vi.spyOn(t.ctx.ai, 'generate').mockImplementation(async (req: any) => {
    const kind = kindOf(req);
    calls.push(kind);
    switch (kind) {
      case 'reply': {
        chatCalls += 1;
        if (chatCalls === 1) return answer(opts.firstChat ? opts.firstChat() : firstOutput()) as any;
        if (opts.failSecondChat) {
          // Make sure the comparison has started before the reply fails.
          await Promise.race([started, new Promise((r) => setTimeout(r, 3000))]);
          throw new Error('模型暂时不可用（测试）');
        }
        return answer({ reply: REPLY, proposals: [], lookups: [] }) as any;
      }
      case 'two_paths': {
        comparisonSignal = req.signal;
        comparisonStarted();
        // In the failing case, wait for the abort (or a timeout) so the recorded state reflects what the route did.
        if (opts.failSecondChat) await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 3000);
          req.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          releaseComparison = () => { clearTimeout(timer); resolve(); };
        });
        if (req.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORTED' });
        return answer(fairPaths()) as any;
      }
      case 'laws': return answer({ checks: [] }) as any;
      case 'route': return answer({ kind: 'none', situationKnown: false }) as any;
      default: return answer({ elements: [], shifts: [], forYou: '', move: '' }) as any;
    }
  });
  try {
    const conv = (await t.call('POST', '/api/chat/conversations', {})).body;
    const res = await t.call('POST', `/api/chat/conversations/${conv.id}/messages`, { content: QUESTION });
    // Recorded after the route has returned, so an abort that happens during the response is visible.
    const signalAbortedAtEnd = comparisonSignal?.aborted;
    releaseComparison?.();
    return { status: res.status, message: res.body.assistant as any, calls, comparisonCalled: comparisonSignal !== undefined, signalAbortedAtEnd };
  } finally {
    spy.mockRestore();
  }
}

describe('a failed chat reply stops its analysis', () => {
  it('1: when the reply fails after the analysis started, the reply is the failure message, no twoPaths, and the comparison signal is aborted', async () => {
    const r = await send({ failSecondChat: true });
    expect(r.status).toBe(200);
    expect(r.calls).toContain('two_paths');
    expect(r.comparisonCalled).toBe(true);
    expect(r.message.content.startsWith('这次没能完成')).toBe(true);
    expect(r.message.twoPaths).toBeUndefined();
    expect(r.signalAbortedAtEnd).toBe(true);
  });

  it('2: when the reply succeeds, the comparison signal is not aborted and twoPaths is attached', async () => {
    const r = await send({ failSecondChat: false });
    expect(r.status).toBe(200);
    expect(r.comparisonCalled).toBe(true);
    expect(r.message.content).toBe(REPLY);
    expect(r.message.twoPaths).toBeDefined();
    expect(r.message.twoPaths.conventional.choice).toBe('进大厂做后端开发');
    expect(r.signalAbortedAtEnd).toBe(false);
  });

  it('3: a single-call reply that succeeds also attaches twoPaths and is not aborted', async () => {
    const r = await send({ failSecondChat: false, firstChat: singleOutput });
    expect(r.status).toBe(200);
    expect(r.message.twoPaths).toBeDefined();
    expect(r.signalAbortedAtEnd).toBe(false);
  });
});
