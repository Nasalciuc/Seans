import { fileURLToPath } from 'node:url';
import { createGrpcClient, type GrpcClient, type Identity } from '@seans/common/grpc';
import { createService } from '@seans/common/service';
import { createTestDatabase, freePort, testLogger } from '@seans/common/testing';
import { UsersServiceService } from '@seans/contracts/users';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readConfig } from '../../src/config.js';
import { serviceOptions } from '../../src/users.module.js';

const person = (): Identity => ({
  accountId: crypto.randomUUID(),
  sessionId: crypto.randomUUID(),
  role: 'user',
});

describe('users', () => {
  /** Closed at the end, the last first, also when only a part of it could be opened. */
  const opened = new AsyncDisposableStack();
  afterAll(() => opened.disposeAsync());
  let users: GrpcClient<typeof UsersServiceService>;
  let db: Client;

  beforeAll(async () => {
    const migrations = fileURLToPath(new URL('../../drizzle', import.meta.url));
    const database = await createTestDatabase(migrations);
    opened.defer(database.drop);
    db = new Client({ connectionString: database.url });
    opened.defer(() => db.end());
    await db.connect();
    const port = await freePort();
    const config = readConfig({ GRPC_PORT: String(port), DATABASE_URL: database.url });
    const app = await createService(serviceOptions(config, testLogger));
    opened.defer(() => app.close());
    users = createGrpcClient(UsersServiceService, `127.0.0.1:${port}`);
    opened.defer(() => users.close());
  });

  it('creates the profile once, even if two requests ask at the same time', async () => {
    const identity = person();
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => users.getMe({}, { identity })),
    );
    const names = new Set(answers.map((a) => a.profile?.displayName));
    expect(names.size).toBe(1);
    expect([...names][0]).toMatch(/^Spectator \d{4}$/);
  });

  it('only reads a profile that is already there', async () => {
    const identity = person();
    const rowVersion = async () => {
      const { profile } = await users.getMe({}, { identity });
      const query = 'SELECT xmin FROM profiles WHERE account_id = $1';
      return { profile, xmin: (await db.query(query, [identity.accountId])).rows[0]?.xmin };
    };
    const created = await rowVersion();
    expect(created.xmin).toBeDefined();
    expect(await rowVersion()).toEqual(created);
  });

  it('changes only what was sent', async () => {
    const identity = person();
    await users.updateMe({ displayName: '  Ștefan Țurcanu ' }, { identity });
    const { profile } = await users.updateMe({ locale: 'ru' }, { identity });
    expect(profile).toMatchObject({ displayName: 'Ștefan Țurcanu', locale: 'ru' });
  });

  it('accepts letters with marks of their own, in any alphabet', async () => {
    const { profile } = await users.updateMe(
      { displayName: 'Т\u0301а\u0300ня O’Neil' },
      { identity: person() },
    );
    expect(profile?.displayName).toBe('Т\u0301а\u0300ня O’Neil');
  });

  it.each([
    'A',
    ' ',
    'x'.repeat(41),
    'Ana\u202Enimda',
    'Ana\u200b',
    'Ana\u034f',
    'Ana\u3164',
    '\u115fAna',
    '<b>Ana</b>',
    '-Ana',
  ])('refuses the name %j', async (displayName) => {
    await expect(users.updateMe({ displayName }, { identity: person() })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      details: { field: 'displayName' },
    });
  });

  it('returns names for a page of reviews and skips strangers', async () => {
    const [ana, ion] = [person(), person()];
    await users.updateMe({ displayName: 'Ana' }, { identity: ana });
    await users.updateMe({ displayName: 'Ион' }, { identity: ion });
    const { profiles } = await users.getProfiles({
      accountIds: [ana.accountId, crypto.randomUUID(), ion.accountId],
    });
    expect(profiles.map((p) => p.displayName).toSorted()).toEqual(['Ana', 'Ион']);
  });
});
