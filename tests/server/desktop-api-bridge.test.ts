import { afterEach, describe, expect, it, vi } from 'vitest';
import { installApiBridge } from '../../apps/desktop-renderer/src/api-bridge';

describe('desktop API bridge handshake', () => {
  afterEach(() => vi.restoreAllMocks());

  it('accepts only the exact workspace origin and iframe source', async () => {
    const listeners = new Map<string, Set<EventListener>>();
    const fakeWindow = {
      addEventListener: vi.fn((type: string, listener: EventListener) => {
        const bucket = listeners.get(type) ?? new Set<EventListener>();
        bucket.add(listener);
        listeners.set(type, bucket);
      }),
      removeEventListener: vi.fn((type: string, listener: EventListener) => listeners.get(type)?.delete(listener)),
    };
    const profile = { profile: 'profile-1' };
    const syntheticResponse = { status: 200, bodyBase64: '', headers: {} };
    const request = { id: 'req-1', path: '/api/tasks', method: 'GET', headers: {}, bodyBase64: null };
    const invoke = vi.fn(async (command: string, args?: { request?: unknown }) => {
      if (command === 'desktop_status') return profile;
      if (command === 'desktop_queue') return [];
      if (command === 'desktop_bootstrap') return undefined;
      if (command === 'desktop_request') return syntheticResponse;
      return undefined;
    });
    const childPostMessage = vi.fn();
    const iframeWindow = { postMessage: childPostMessage };
    const otherWindow = { postMessage: vi.fn() };
    const frame = { contentWindow: iframeWindow } as unknown as HTMLIFrameElement;
    const channels: Array<{ port1: { onmessage: ((event: { data: unknown }) => void) | null; start: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn> }; port2: object }> = [];
    const FakeMessageChannel = vi.fn(function (this: unknown) {
      const channel = {
        port1: { onmessage: null, start: vi.fn(), close: vi.fn(), postMessage: vi.fn() },
        port2: {},
      };
      channels.push(channel);
      return channel;
    });

    vi.stubGlobal('window', Object.assign(fakeWindow, { __TAURI__: { core: { invoke } } }));
    vi.stubGlobal('MessageChannel', FakeMessageChannel);

    let removeBridge: (() => void) | undefined;
    try {
      removeBridge = installApiBridge(() => frame);
      const dispatchMessage = (event: { origin: string; source: object; data: unknown }) => {
        for (const listener of listeners.get('message') ?? []) listener(event as unknown as MessageEvent);
      };

      dispatchMessage({ origin: 'http://localhost:4300', source: iframeWindow, data: { type: 'sunos-desktop-hello', nonce: 'wrong-origin' } });
      dispatchMessage({ origin: 'http://127.0.0.1:4300', source: otherWindow, data: { type: 'sunos-desktop-hello', nonce: 'wrong-source' } });

      expect(FakeMessageChannel).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();

      dispatchMessage({ origin: 'http://127.0.0.1:4300', source: iframeWindow, data: { type: 'sunos-desktop-hello', nonce: 'valid-nonce' } });

      expect(FakeMessageChannel).toHaveBeenCalledTimes(1);
      expect(channels).toHaveLength(1);
      expect(channels[0].port1.start).toHaveBeenCalledTimes(1);
      expect(childPostMessage).toHaveBeenCalledTimes(1);
      expect(childPostMessage).toHaveBeenCalledWith(
        { type: 'sunos-desktop-ready', nonce: 'valid-nonce' },
        'http://127.0.0.1:4300',
        [channels[0].port2],
      );

      const port = channels[0].port1;
      expect(port.onmessage).not.toBeNull();
      await port.onmessage?.({ data: { type: 'request', request } });

      expect(invoke.mock.calls.filter(([command]) => command === 'desktop_request')).toEqual([
        ['desktop_request', { request }],
      ]);
      expect(port.postMessage).toHaveBeenCalledWith({ id: 'req-1', result: syntheticResponse });
    } finally {
      removeBridge?.();
      vi.restoreAllMocks();
    }
  });
});
