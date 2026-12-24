import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError } from 'pg';

/** Never written down, however deep they are in a logged object. In lower case. */
const SECRET_FIELDS = new Set([
  'authorization',
  'cookie',
  'code',
  'email',
  'accesstoken',
  'refreshtoken',
  'password',
]);

/** A mail server quotes the address it refuses. */
const EMAIL = /[^\s<>"'(]{1,64}@[^\s<>"')]+/g;

/** A copy that may go into a log. An object it has already met is not copied again. */
export function redact(value: unknown, met = new WeakSet<object>()): unknown {
  // Never written anyway, except for `toJSON`: that one would be called later, and bring its own.
  if (typeof value === 'function') return undefined;
  if (typeof value !== 'object' || value === null || value instanceof Date) return value;
  if (met.has(value)) return '[repeated]';
  met.add(value);
  if (value instanceof Error) return describeError(value, met);
  if (Array.isArray(value)) return value.map((item) => redact(item, met));
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      SECRET_FIELDS.has(name.toLowerCase()) ? '[redacted]' : redact(item, met),
    ]),
  );
}

/** What an error says, without the values it quotes. */
export function safeMessage(error: Error): string {
  if (error instanceof DrizzleQueryError) return `Failed query: ${error.query}`;
  if (error instanceof DatabaseError) return `Postgres refused it, code ${error.code}`;
  return error.message.replace(EMAIL, '[email]');
}

function describeError(error: Error, met: WeakSet<object>): object {
  const { stack = '', message, cause } = error;
  const { code, constraint, details, errors } = error as {
    code?: unknown;
    constraint?: unknown;
    details?: unknown;
    errors?: unknown;
  };
  // The stack repeats the message, which can be several lines long. Only the frames are kept.
  const start = stack.indexOf(message);
  return {
    type: error.constructor.name,
    message: safeMessage(error),
    code,
    constraint,
    details: redact(details, met),
    errors: redact(errors, met),
    stack: start < 0 ? undefined : stack.slice(start + message.length).trimStart(),
    cause: redact(cause, met),
  };
}
