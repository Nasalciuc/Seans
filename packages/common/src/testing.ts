import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import * as grpc from '@grpc/grpc-js';
import { type Channel, connect } from 'amqplib';
import { Client } from 'pg';
import { runMigrations } from './db.js';
import { DomainError } from './errors.js';
import { RETRY_DELAYS_MS } from './events.js';
import { type GrpcHandlers, type GrpcService, toGrpcStatus } from './grpc.js';
import { createLogger } from './logger.js';

/**
 * Integration tests run against real servers. Locally they come from
 * `docker compose up`, in CI from service containers.
 */
export const testUrls = {
  postgres: process.env.TEST_POSTGRES_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
  redis: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15',
  rabbitmq: process.env.TEST_RABBITMQ_URL ?? 'amqp://guest:guest@127.0.0.1:5672',
  mailpit: process.env.TEST_MAILPIT_URL ?? 'http://127.0.0.1:8025',
};

export const testLogger = createLogger({
  service: 'test',
  level: process.env.TEST_LOG_LEVEL ?? 'silent',
});

export const uniqueName = (prefix: string) => `${prefix}_${randomBytes(6).toString('hex')}`;

/** An empty database with the service's migrations applied; `drop` removes it. */
export async function createTestDatabase(migrationsFolder?: string) {
  const name = uniqueName('test');
  const admin = async (statement: string) => {
    const client = new Client({ connectionString: testUrls.postgres });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  await admin(`CREATE DATABASE ${name}`);
  // As on the real server (infra/postgres): with the default, meant for spinning disks, the
  // planner reads whole tables where an index is ten times faster.
  await admin(`ALTER DATABASE ${name} SET random_page_cost = 1.1`);
  const url = new URL(testUrls.postgres);
  url.pathname = `/${name}`;
  if (migrationsFolder) await runMigrations(migrationsFolder, url.href);
  return { url: url.href, drop: () => admin(`DROP DATABASE ${name} WITH (FORCE)`) };
}

/** What a service never does: looks into queues and deletes them. */
export async function withBroker<T>(work: (channel: Channel) => Promise<T>): Promise<T> {
  const connection = await connect(testUrls.rabbitmq);
  try {
    return await work(await connection.createChannel());
  } finally {
    await connection.close();
  }
}

/** Removes everything the bus of a service has created, except the exchange. */
export const deleteQueues = (service: string) =>
  withBroker(async (channel) => {
    const retries = RETRY_DELAYS_MS.map((_, attempt) => `${service}.retry.${attempt + 1}`);
    for (const queue of [service, `${service}.dlq`, ...retries]) await channel.deleteQueue(queue);
  });

/** A port nobody listens on, for services that must be told theirs. */
export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });

export function createTestKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** Polls until the check passes. For effects that arrive through the broker. */
export async function eventually<T>(check: () => Promise<T>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

export type FakeHandlers<S extends GrpcService> = {
  -readonly [M in keyof S]?: GrpcHandlers<S>[M];
};

/**
 * A stand-in for a service, for tests of whoever calls it. Methods that are not given answer
 * UNIMPLEMENTED. Handlers can be swapped between tests: the object is read at every call.
 */
export async function startFakeService<S extends GrpcService>(
  definition: S,
  handlers: FakeHandlers<S>,
  port = 0,
) {
  const server = new grpc.Server();
  const answer =
    (name: string): grpc.handleUnaryCall<unknown, unknown> =>
    async (call, reply) => {
      const handler = handlers[name as keyof S];
      if (!handler) return reply({ code: grpc.status.UNIMPLEMENTED });
      try {
        reply(null, await handler(call.request as never, call.metadata));
      } catch (error) {
        const known = error instanceof DomainError ? error : new DomainError('INTERNAL', 'fake');
        reply(toGrpcStatus(known));
      }
    };
  server.addService(
    definition,
    Object.fromEntries(Object.keys(definition).map((name) => [name, answer(name)])),
  );
  const bound = await new Promise<number>((resolve, reject) =>
    server.bindAsync(
      `127.0.0.1:${port}`,
      grpc.ServerCredentials.createInsecure(),
      (error, value) => (error ? reject(error) : resolve(value)),
    ),
  );
  return { url: `127.0.0.1:${bound}`, stop: () => server.forceShutdown() };
}
