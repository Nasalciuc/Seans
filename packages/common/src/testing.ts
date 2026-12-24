import { generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import { createServer } from 'node:net';
import * as grpc from '@grpc/grpc-js';
import { type Channel, connect } from 'amqplib';
import { Client } from 'pg';
import { runMigrations } from './db.js';
import { DomainError } from './errors.js';
import {
  type EventBus,
  type EventData,
  type EventHandled,
  type EventType,
  eventHandled,
} from './events.js';
import { type GrpcHandlers, type GrpcService, toGrpcStatus } from './grpc.js';
import { createLogger } from './logger.js';
import { eventsConsumed } from './metrics.js';

/** Integration tests run against real servers: those of `pnpm infra`, or others if told so. */
export const testUrls = {
  postgres: process.env.TEST_POSTGRES_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres',
  redis: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15',
  rabbitmq: process.env.TEST_RABBITMQ_URL ?? 'amqp://guest:guest@127.0.0.1:5672',
  rabbitmqAdmin: process.env.TEST_RABBITMQ_ADMIN_URL ?? 'http://127.0.0.1:15672',
  mailpit: process.env.TEST_MAILPIT_URL ?? 'http://127.0.0.1:8026',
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
  const url = new URL(testUrls.postgres);
  url.pathname = `/${name}`;
  const drop = () => admin(`DROP DATABASE ${name} WITH (FORCE)`);

  await admin(`CREATE DATABASE ${name}`);
  try {
    // As on the real server (infra/postgres): with the default, meant for spinning disks, the
    // planner reads whole tables where an index is ten times faster.
    await admin(`ALTER DATABASE ${name} SET random_page_cost = 1.1`);
    if (migrationsFolder) await runMigrations(migrationsFolder, url.href);
  } catch (error) {
    // Nobody else knows that it exists.
    await drop().catch(() => undefined);
    throw error;
  }
  return { url: url.href, drop };
}

/** A broker with nothing in it, whatever else runs on this server; `drop` removes it. */
export async function createTestBroker() {
  const url = new URL(testUrls.rabbitmq);
  url.pathname = `/${uniqueName('test')}`;
  const { username, password } = url;
  // As the library does with an address that names nobody.
  const login = decodeURIComponent(
    username || password ? `${username}:${password}` : 'guest:guest',
  );
  const admin = async (method: 'PUT' | 'DELETE') => {
    const response = await fetch(`${testUrls.rabbitmqAdmin}/api/vhosts${url.pathname}`, {
      method,
      headers: { authorization: `Basic ${Buffer.from(login).toString('base64')}` },
    });
    if (!response.ok) throw new Error(`the broker answered ${response.status}`);
  };
  await admin('PUT');
  return { url: url.href, drop: () => admin('DELETE') };
}

/** What a service never does: looks into the queues of others. */
export async function withBroker<T>(
  url: string,
  work: (channel: Channel) => Promise<T>,
): Promise<T> {
  const connection = await connect(url);
  try {
    return await work(await connection.createChannel());
  } finally {
    await connection.close();
  }
}

const canListen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, () => server.close(() => resolve(true)));
  });

let nextPort = randomInt(20_000, 30_000);
/**
 * A port nobody listens on, for services that must be told theirs. None is given twice, and none
 * is of those the system gives to outgoing connections, which could take it in the meantime.
 */
export async function freePort(): Promise<number> {
  const port = nextPort++;
  return (await canListen(port)) ? port : freePort();
}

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

/** How many events the services in this process are done with, in one way or another. */
export async function countHandled(type: EventType, outcome = 'ok'): Promise<number> {
  const { values } = await eventsConsumed.get();
  const counted = values.find((value) => {
    const labels: Record<string, unknown> = value.labels;
    return labels.type === type && labels.outcome === outcome;
  });
  return counted?.value ?? 0;
}

const handled = new Set<string>();
eventHandled.subscribe((message) => {
  const { service, id } = message as EventHandled;
  handled.add(`${service} ${id}`);
});

/** Sends an event, and waits until the service it is for, in this process, is done with it. */
export async function deliver<T extends EventType>(
  bus: EventBus,
  service: string,
  type: T,
  data: EventData<T>,
): Promise<void> {
  const id = crypto.randomUUID();
  await bus.publish(type, data, { id });
  await eventually(async () => {
    if (!handled.has(`${service} ${id}`)) throw new Error(`${service} is not done with ${type}`);
  });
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
        reply(null, await handler(call.request as never, call.metadata, call));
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
