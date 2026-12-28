export type SessionResumeErrorKind = 'not_found' | 'already_owned' | 'other';

/**
 * Classifies errors thrown by `ctx.agents.resume(...)` strictly so only genuinely
 * missing sessions fall back to `create()` with the same ID. Already-owned locks
 * must self-heal to a new ID or surface, and unknown errors must be rethrown verbatim.
 */
export function classifySessionResumeError(err: unknown): SessionResumeErrorKind {
  if (!(err instanceof Error)) {
    return 'other';
  }
  if (
    err.name === 'SessionPersistenceNotFoundError' ||
    err.message === 'SESSION_NOT_FOUND' ||
    /^session ".*" not found$/i.test(err.message)
  ) {
    return 'not_found';
  }
  if (
    err.name === 'SessionAlreadyOwnedError' ||
    /already owned by an active write handle/i.test(err.message)
  ) {
    return 'already_owned';
  }
  return 'other';
}
