/** Serializes writes for one editor; a failed write does not block the next save. */
export function createSaveQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(write: () => Promise<T>): Promise<T> {
      const next = tail.then(write);
      tail = next.catch(() => undefined);
      return next;
    },
  };
}
