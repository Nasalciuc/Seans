/** The closed list of ways a call can fail. The gateway maps each one to an HTTP status, once. */
export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'UNAUTHENTICATED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'ALREADY_EXISTS'
  | 'FAILED_PRECONDITION'
  | 'RESOURCE_EXHAUSTED'
  | 'UNAVAILABLE'
  | 'DEADLINE_EXCEEDED'
  | 'INTERNAL';

export type ErrorDetails = Record<string, string | number | boolean | string[]>;

/**
 * A failure the caller is meant to see. `reason` is stable and machine-readable, in the form of
 * `otp_wrong`: any other form does not get from one service to the next. The interface turns it
 * into a sentence. Anything else that is thrown becomes INTERNAL and only shows up in the logs.
 */
export class DomainError extends Error {
  override readonly name = 'DomainError';

  constructor(
    readonly code: ErrorCode,
    readonly reason: string,
    readonly details: ErrorDetails = {},
  ) {
    super(reason);
  }
}

export const invalid = (reason: string, details?: ErrorDetails) =>
  new DomainError('INVALID_ARGUMENT', reason, details);
export const unauthenticated = (reason = 'login_required') =>
  new DomainError('UNAUTHENTICATED', reason);
export const forbidden = (reason = 'forbidden') => new DomainError('PERMISSION_DENIED', reason);
export const notFound = (reason: string) => new DomainError('NOT_FOUND', reason);
export const tooMany = (reason: string, retryAfterSeconds: number) =>
  new DomainError('RESOURCE_EXHAUSTED', reason, { retryAfterSeconds });
export const unavailable = (reason: string) => new DomainError('UNAVAILABLE', reason);
