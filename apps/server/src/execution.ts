import { AsyncLocalStorage } from 'node:async_hooks';

/** Cancellation follows all model calls belonging to one background operation. */
export const executionSignals = new AsyncLocalStorage<AbortSignal>();
