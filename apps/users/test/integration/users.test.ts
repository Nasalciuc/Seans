import type { INestApplicationContext } from '@nestjs/common';
import { createGrpcClient, type GrpcClient, type Identity } from '@seans/common/grpc';
import { createService } from '@seans/common/service';
import { createTestDatabase, freePort, testLogger } from '@seans/common/testing';
import { UsersServiceService } from '@seans/contracts/users';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readConfig } from '../../src/config.js';
import { serviceOptions } from '../../src/users.module.js';

const person = (): Identity => ({
  accountId: crypto.randomUUID(),
  sessionId: crypto.randomUUID(),
  role: 'user',
});

describe('users', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: INestApplicationContext;
  let users: GrpcClient<typeof UsersServiceService>;

  beforeAll(async () => {
    database = await createTestDatabase(new URL('../../drizzle', import.meta.url).pathname);
    const port = await freePort();
    const config = readConfig({ GRPC_PORT: String(port), DATABASE_URL: database.url });
    app = await createService(serviceOptions(config, testLogger));
    users = createGrpcClient(UsersServiceService, `127.0.0.1:${port}`);
  });
  afterAll(async () => {
    users?.close();
    await app?.close();
    await database.drop();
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

  it('changes only what was sent', async () => {
    const identity = person();
    await users.updateMe({ displayName: '  Ștefan Țurcanu ' }, { identity });
    const { profile } = await users.updateMe({ locale: 'ru' }, { identity });
    expect(profile).toMatchObject({ displayName: 'Ștefan Țurcanu', locale: 'ru' });
  });

  it.each(['A', ' ', 'x'.repeat(41), 'Ana\u202Enimda', 'Ana\u200b', '<b>Ana</b>', '-Ana'])(
    'refuses the name %j',
    async (displayName) => {
      await expect(users.updateMe({ displayName }, { identity: person() })).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        details: { field: 'displayName' },
      });
    },
  );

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
