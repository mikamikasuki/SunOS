import { afterEach, describe, expect, it, vi } from 'vitest';
import { invokeProvider } from '../../apps/server/src/ai/providers.js';
import type { ProviderCall, ProviderRecord } from '../../apps/server/src/ai/types.js';

const provider: ProviderRecord = {
  id: 'test-provider',
  kind: 'openai_compatible',
  name: 'Test provider',
  location: 'local',
  base_url: 'http://127.0.0.1:9999/v1',
  api_key: null,
  models: [],
  enabled: true,
};

function call(): ProviderCall {
  return {
    provider,
    model: 'test-model',
    effort: null,
    messages: [{ role: 'user', content: 'hello' }],
    maxTokens: 32,
    signal: new AbortController().signal,
  };
}

const anthropicProvider: ProviderRecord = {
  ...provider,
  kind: 'anthropic',
  name: 'Test Anthropic provider',
  base_url: 'https://api.anthropic.com',
  api_key: 'test-api-key',
};

function anthropicCall(): ProviderCall {
  return { ...call(), provider: anthropicProvider };
}

function response(finish_reason: string, content: string) {
  return new Response(JSON.stringify({
    choices: [{ finish_reason, message: { content } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAI-compatible terminal states', () => {
  it('returns MODEL_INCOMPLETE and retains partial text when finish_reason is length', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response('length', 'partial answer')));

    await expect(invokeProvider(call())).resolves.toMatchObject({
      text: 'partial answer',
      failure: { code: 'MODEL_INCOMPLETE' },
    });
  });

  it('returns MODEL_REFUSED when finish_reason is content_filter', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response('content_filter', '')));

    await expect(invokeProvider(call())).resolves.toMatchObject({
      failure: { code: 'MODEL_REFUSED' },
    });
  });
});

function anthropicResponse(stopReason: string, text: string, id: number) {
  return new Response(JSON.stringify({
    id: `msg_test_${id}`,
    type: 'message',
    role: 'assistant',
    model: 'test-model',
    content: [{ type: 'text', text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

describe('Anthropic terminal states', () => {
  it('continues five pause_turn responses and returns all text in order', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 1 ', 1))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 2 ', 2))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 3 ', 3))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 4 ', 4))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 5 ', 5))
      .mockResolvedValueOnce(anthropicResponse('end_turn', 'part 6', 6));
    vi.stubGlobal('fetch', fetchMock);

    await expect(invokeProvider(anthropicCall())).resolves.toMatchObject({ text: 'part 1 part 2 part 3 part 4 part 5 part 6' });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    const finalRequest = JSON.parse(String(fetchMock.mock.calls[5][1]?.body));
    expect(finalRequest.messages).toHaveLength(6);
    expect(finalRequest.messages.slice(1).map((message: { role: string; content: { type: string; text: string }[] }) => message)).toEqual(
      Array.from({ length: 5 }, (_, index) => ({
        role: 'assistant',
        content: [{ type: 'text', text: `part ${index + 1} ` }],
      })),
    );
  });

  it('returns MODEL_INCOMPLETE and accumulated text after a non-success stop reason', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 1 ', 1))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 2 ', 2))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 3 ', 3))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 4 ', 4))
      .mockResolvedValueOnce(anthropicResponse('pause_turn', 'part 5 ', 5))
      .mockResolvedValueOnce(anthropicResponse('max_tokens', 'partial ending', 6));
    vi.stubGlobal('fetch', fetchMock);

    await expect(invokeProvider(anthropicCall())).resolves.toMatchObject({
      text: 'part 1 part 2 part 3 part 4 part 5 partial ending',
      failure: { code: 'MODEL_INCOMPLETE' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
