import { describe, expect, it } from 'vitest';
import { createSaveQueue } from '../../apps/web/features/workflows/save-queue.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('workflow save queue', () => {
  it('releases the next queued write after a write fails', async () => {
    const queue = createSaveQueue();
    const first = deferred<string>();
    const second = deferred<string>();
    const order: string[] = [];

    const failedWrite = queue.run(() => { order.push('first'); return first.promise; });
    const followingWrite = queue.run(() => { order.push('second'); return second.promise; });
    expect(order).toEqual([]);

    first.reject(new Error('write failed'));
    await expect(failedWrite).rejects.toThrow('write failed');
    await Promise.resolve();
    expect(order).toEqual(['first', 'second']);

    second.resolve('saved');
    await expect(followingWrite).resolves.toBe('saved');
  });
});
