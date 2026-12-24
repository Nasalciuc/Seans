import dns from 'node:dns';
import * as grpc from '@grpc/grpc-js';
import { Film, FilmKind } from '@seans/contracts/catalog';
import { UsersServiceService } from '@seans/contracts/users';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { runInContext } from '../../src/context.js';
import { DomainError } from '../../src/errors.js';
import {
  createGrpcClient,
  fromGrpcError,
  requireAdmin,
  requireIdentity,
  toGrpcStatus,
} from '../../src/grpc.js';

const identity = { accountId: 'a-1', sessionId: 's-1', role: 'user' as const };

describe('gRPC client', () => {
  const server = new grpc.Server();
  afterAll(() => server.forceShutdown());
  let client: ReturnType<typeof createGrpcClient<typeof UsersServiceService>>;
  let seen: grpc.Metadata;
  let failures: DomainError[] = [];
  /** By when each call had to be answered. */
  const deadlines: number[] = [];

  beforeAll(async () => {
    server.addService(UsersServiceService, {
      getMe: (call: grpc.ServerUnaryCall<unknown, unknown>, reply: grpc.sendUnaryData<unknown>) => {
        deadlines.push(Number(call.getDeadline()));
        seen = call.metadata;
        const failure = failures.shift();
        if (failure) return reply(toGrpcStatus(failure));
        const profile = { accountId: 'a-1', displayName: 'Ana', locale: 'ro' };
        return reply(null, { profile });
      },
      // Never answers.
      updateMe: () => {},
      getProfiles: () => {},
    });
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, bound) =>
        error ? reject(error) : resolve(bound),
      ),
    );
    client = createGrpcClient(UsersServiceService, `127.0.0.1:${port}`);
  });
  afterAll(() => client?.close());

  it('carries identity and request id, and returns a typed answer', async () => {
    const answer = await runInContext({ requestId: 'req-12345678' }, () =>
      client.getMe({}, { identity }),
    );
    expect(answer.profile?.displayName).toBe('Ana');
    expect(requireIdentity(seen)).toEqual(identity);
    expect(seen.get('x-request-id')).toEqual(['req-12345678']);
  });

  it('brings the reason and the details of a failure back', async () => {
    failures = [new DomainError('RESOURCE_EXHAUSTED', 'too_many_codes', { retryAfterSeconds: 42 })];
    await expect(client.getMe({})).rejects.toMatchObject({
      code: 'RESOURCE_EXHAUSTED',
      reason: 'too_many_codes',
      details: { retryAfterSeconds: 42 },
    });
  });

  it('tells what the service said from what the connection did', async () => {
    failures = [new DomainError('UNAVAILABLE', 'tmdb_unavailable')];
    await expect(client.getMe({})).rejects.toMatchObject({ reason: 'tmdb_unavailable' });

    const nobody = createGrpcClient(UsersServiceService, '127.0.0.1:1');
    onTestFinished(() => nobody.close());
    await expect(nobody.getMe({})).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      reason: 'service_unavailable',
    });
  });

  it.each(['{"cut', 'null', '[1]', '"text"'])('is not brought down by the details %s', (raw) => {
    const metadata = new grpc.Metadata();
    metadata.set('error-details-bin', Buffer.from(raw));
    const error = Object.assign(new Error(), {
      code: grpc.status.NOT_FOUND,
      details: 'no_such_film',
      metadata,
    });
    expect(fromGrpcError(error)).toMatchObject({ reason: 'no_such_film', details: {} });
  });

  it('gives up at the deadline', async () => {
    const started = Date.now();
    await expect(client.updateMe({}, { deadlineMs: 100 })).rejects.toMatchObject({
      code: 'DEADLINE_EXCEEDED',
    });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('tries once more only when asked, and only if the service is unreachable', async () => {
    failures = [new DomainError('UNAVAILABLE', 'x')];
    deadlines.length = 0;
    await expect(client.getMe({}, { retry: true })).resolves.toBeDefined();
    expect(deadlines).toHaveLength(2);

    failures = [new DomainError('NOT_FOUND', 'x')];
    deadlines.length = 0;
    await expect(client.getMe({}, { retry: true })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(deadlines).toHaveLength(1);
  });

  it('gives the second try only the time that is left', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    onTestFinished(() => void vi.restoreAllMocks());
    failures = [new DomainError('UNAVAILABLE', 'x')];
    deadlines.length = 0;
    await client.getMe({}, { retry: true });
    // The pause between them was 150 ms.
    const [first, second] = deadlines;
    expect(Number(second) - Number(first)).toBeLessThan(100);

    // Not enough for the pause: what the first one said is the answer.
    failures = [new DomainError('UNAVAILABLE', 'busy')];
    deadlines.length = 0;
    const hurried = client.getMe({}, { retry: true, deadlineMs: 140 });
    await expect(hurried).rejects.toMatchObject({ reason: 'busy' });
    expect(deadlines).toHaveLength(1);
  });

  it('does not try again if it wakes up too late', async () => {
    const deadlineMs = 1000;
    const beBusy = () => {
      const end = Date.now() + deadlineMs;
      while (Date.now() < end);
    };
    // The length of the pause is drawn right before it begins.
    vi.spyOn(Math, 'random').mockImplementation(() => {
      setImmediate(beBusy);
      return 1;
    });
    onTestFinished(() => void vi.restoreAllMocks());
    failures = [new DomainError('UNAVAILABLE', 'busy')];
    deadlines.length = 0;
    const answer = client.getMe({}, { retry: true, deadlineMs });
    await expect(answer).rejects.toMatchObject({ reason: 'busy' });
    // A second one would get here even now.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(deadlines).toHaveLength(1);
  });
});

describe('replicas', () => {
  /** The second one has another address and the same port, like containers of one service. */
  const HOSTS = ['127.0.0.1', '127.0.0.2'];
  const served = new Map<string, number>();
  const servers: grpc.Server[] = [];
  afterAll(() => {
    vi.restoreAllMocks();
    for (const server of servers) server.forceShutdown();
  });

  const start = (host: string, port: number) => {
    // As in grpcServerOptions, only faster.
    const server = new grpc.Server({ 'grpc.max_connection_age_ms': 200 });
    servers.push(server);
    server.addService(UsersServiceService, {
      getMe: (_: unknown, reply: grpc.sendUnaryData<unknown>) => {
        served.set(host, (served.get(host) ?? 0) + 1);
        reply(null, {});
      },
    } as unknown as grpc.UntypedServiceImplementation);
    return new Promise<number>((resolve, reject) =>
      server.bindAsync(
        `${host}:${port}`,
        grpc.ServerCredentials.createInsecure(),
        (error, bound) => (error ? reject(error) : resolve(bound)),
      ),
    );
  };

  // Longer than the wait for the replica, and the calls after it.
  const timeout = 15_000;
  it('a replica added later gets its share, without restarting anyone', { timeout }, async () => {
    const [first, second] = HOSTS as [string, string];
    const port = await start(first, 0);
    const addresses = [{ address: first, family: 4 }];
    vi.spyOn(dns.promises, 'lookup').mockImplementation((async () => addresses) as never);
    const client = createGrpcClient(UsersServiceService, `users.test:${port}`, {
      'grpc.dns_min_time_between_resolutions_ms': 50,
    });
    onTestFinished(() => client.close());
    // Connections live so little here that a call can be refused by two of them in a row. The
    // gateway tries its reads once more, and so does this.
    const call = () => client.getMe({}, { retry: true });
    await call();
    expect(served.get(second)).toBeUndefined();

    await start(second, port);
    addresses.push({ address: second, family: 4 });
    await vi.waitFor(
      async () => {
        await call();
        expect(served.get(second)).toBeGreaterThan(0);
      },
      { timeout: 5000, interval: 10 },
    );

    served.clear();
    for (let i = 0; i < 100; i++) await call();
    for (const host of HOSTS) expect(served.get(host), host).toBeGreaterThan(25);
  });
});

describe('contracts', () => {
  it('a kind of film added later does not make the answer unreadable', () => {
    // Field 6, the kind, has the value 99.
    expect(Film.decode(Buffer.from([0x30, 99])).kind).toBe(FilmKind.UNRECOGNIZED);
  });
});

describe('identity', () => {
  it('is required, and admin is required separately', () => {
    const metadata = new grpc.Metadata();
    expect(() => requireIdentity(metadata)).toThrow(DomainError);
    metadata.set('x-account-id', 'a');
    metadata.set('x-session-id', 's');
    metadata.set('x-role', 'user');
    expect(() => requireAdmin(metadata)).toThrow('admin_only');
    metadata.set('x-role', 'admin');
    expect(requireAdmin(metadata).role).toBe('admin');
  });
});
