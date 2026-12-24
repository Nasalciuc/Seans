import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError } from 'pg';
import { describe, expect, it } from 'vitest';
import { DomainError } from '../../src/errors.js';
import { createLogger, NestLogger } from '../../src/logger.js';

const lines: string[] = [];
const logger = createLogger(
  { service: 'test', level: 'trace' },
  { write: (line: string) => lines.push(line) },
);

const logged = (entry: object) => {
  lines.length = 0;
  logger.info(entry, 'message');
  return { text: lines.join(), json: JSON.parse(lines[0] ?? '{}') };
};

/** What Drizzle throws when Postgres refuses a row: both errors quote its values. */
const refusedRow = () => {
  const cause = new DatabaseError('Key (email)=(ana@example.com) already exists.', 1, 'error');
  Object.assign(cause, {
    code: '23505',
    constraint: 'accounts_email',
    detail: 'Key (email)=(ana@example.com) already exists.',
  });
  return new DrizzleQueryError(
    'insert into accounts (email) values ($1)',
    ['ana@example.com'],
    cause,
  );
};

describe('logs', () => {
  it('hide secrets however deep they are and however they are written', () => {
    const { text, json } = logged({
      request: { headers: { Authorization: 'Bearer abc' }, list: [{ user: { email: 'a@b.md' } }] },
      tokens: { accessToken: 'abc', refreshToken: 'abc' },
      filmId: 'f-1',
    });
    expect(text).not.toMatch(/abc|a@b\.md/);
    expect(json.request.list[0].user.email).toBe('[redacted]');
    expect(json).toMatchObject({ service: 'test', level: 'info', msg: 'message', filmId: 'f-1' });
  });

  it('do not let an object write itself in its own way', () => {
    const { text } = logged({ payload: { filmId: 'f-1', toJSON: () => ({ password: 'abc' }) } });
    expect(text).toContain('f-1');
    expect(text).not.toContain('abc');
  });

  it('show the query that failed, not the values', () => {
    const { text, json } = logged({ err: refusedRow() });
    expect(text).not.toContain('ana@example.com');
    expect(json.err.message).toContain('insert into accounts');
    expect(json.err.cause).toMatchObject({ code: '23505', constraint: 'accounts_email' });
    expect(json.err.stack).toMatch(/^at /);
  });

  it('do not borrow the words of an error when none were given', () => {
    lines.length = 0;
    logger.error(new Error('no such person: ana@example.com'));
    logger.error(new Error('no such person: ana@example.com'), undefined);
    logger.error({ err: new Error('no such person: ana@example.com') });
    expect(lines).toHaveLength(3);
    expect(lines.join()).not.toContain('ana@example.com');
    expect(lines.join()).toContain('no such person: [email]');
  });

  it('hide the address a mail server quotes', () => {
    const { json } = logged({ err: new Error('550 <ana@example.com>: no such mailbox') });
    expect(json.err.message).toBe('550 <[email]>: no such mailbox');
  });

  it('keep what helps: the reason, the details and the cause', () => {
    const refused = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    const failure = new DomainError('UNAVAILABLE', 'tmdb_unavailable', { attempts: 2 });
    failure.cause = new AggregateError([refused]);
    expect(logged({ err: failure }).json.err).toMatchObject({
      type: 'DomainError',
      message: 'tmdb_unavailable',
      code: 'UNAVAILABLE',
      details: { attempts: 2 },
      cause: { errors: [{ message: 'connect refused', code: 'ECONNREFUSED' }] },
    });
  });

  it('survive an object that contains itself', () => {
    const loop: Record<string, unknown> = { name: 'loop' };
    loop.self = loop;
    expect(logged({ loop }).json.loop).toEqual({ name: 'loop', self: '[repeated]' });
  });

  it('are as careful with the errors NestJS reports by itself', () => {
    lines.length = 0;
    new NestLogger(logger).error(refusedRow());
    expect(lines.join()).toContain('insert into accounts');
    expect(lines.join()).not.toContain('ana@example.com');
  });
});
