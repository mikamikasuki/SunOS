import { describe, expect, it } from 'vitest';
import { textChange } from '../../apps/server/src/chat/agent.js';

// How a long text edit in a workflow step is described in a proposal: the changed part, not two identical cut-off starts.
const prompt = '本周完成：{{done.text}} 本周日记：{{journal.text}} 请写一份简短复盘，包括做得好的、可以改进的和下周重点。';

describe('textChange', () => {
  it('describes an insertion in the middle with the text before it', () => {
    expect(textChange(prompt, prompt.replace('{{journal.text}} ', '{{journal.text}} 本周睡眠：{{sleep.text}} '))).toBe('在「…{{journal.text}}」后面加上「本周睡眠：{{sleep.text}}」');
  });
  it('describes an addition at the end', () => {
    expect(textChange(prompt, `${prompt} 结尾加一句鼓励。`)).toBe('末尾加上「结尾加一句鼓励。」');
  });
  it('describes a deletion', () => {
    expect(textChange(prompt, prompt.replace(' 本周日记：{{journal.text}}', ''))).toBe('删去「本周日记：{{journal.text}}」');
  });
  it('shows both sides of a rewrite, the changed part visible in each', () => {
    const out = textChange(prompt, prompt.replace('简短复盘', '三段式复盘'))!;
    expect(out).toContain('简短复盘');
    expect(out).toContain('三段式复盘');
    expect(out).toContain(' → ');
  });
  it('leaves short texts to the plain before → after form', () => {
    expect(textChange('短', '短文')).toBeNull();
  });
});
