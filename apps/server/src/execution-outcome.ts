/** A concrete pre-dispatch failure: retrying cannot repeat an already-started effect. */
export class NotDispatchedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'NotDispatchedError';
  }
}

/** A direct HTTP response explicitly refused the action, rather than losing its result. */
export class EffectRejectedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'EffectRejectedError';
  }
}
