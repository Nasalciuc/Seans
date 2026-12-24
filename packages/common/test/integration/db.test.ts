import { once } from 'node:events';
import { type AddressInfo, createConnection, createServer, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createDatabase } from '../../src/db.js';
import { testLogger, testUrls } from '../../src/testing.js';

const POOL = 5;
const open = (url: string) => {
  const { db, pool } = createDatabase({
    url,
    schema: {},
    name: 'test',
    logger: testLogger,
    maxConnections: POOL,
  });
  onTestFinished(() => pool.end());
  return db;
};

/** Stands between us and the server. The connections it has at that moment can go silent. */
async function startWire(address: string) {
  const { host, port } = new Client(address);
  const connected = new Set<object>();
  const silent = new Set<object>();
  const server = createServer((near) => {
    connected.add(near);
    const passOn = (from: Socket, to: Socket) => {
      from.on('data', (data) => silent.has(near) || to.write(data));
      from.on('close', () => to.destroy());
      from.on('error', () => {});
    };
    const far = createConnection(port, host);
    passOn(near, far);
    passOn(far, near);
  }).listen(0);
  onTestFinished(() => void server.close());
  await once(server, 'listening');
  const url = new URL(address);
  url.host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const goSilent = () => {
    for (const socket of connected) silent.add(socket);
    return silent.size;
  };
  return { url: url.href, goSilent };
}

describe('a connection to the database', () => {
  // Whatever is thrown outside of the transaction would end the whole process.
  it('can be cut in the middle of a transaction', async () => {
    const [db, other] = [open(testUrls.postgres), open(testUrls.postgres)];
    const cut = db.transaction(async (tx) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      await other.execute(sql`SELECT pg_terminate_backend(${rows[0]?.pid})`);
      await sleep(100);
      await tx.execute(sql`SELECT 1`);
    });
    await expect(cut).rejects.toThrow();
    await expect(db.execute(sql`SELECT 1`)).resolves.toBeDefined();
  });

  it('is replaced after it has gone silent, even if that was the whole pool', async () => {
    const wire = await startWire(testUrls.postgres);
    const db = open(wire.url);
    const all = (work: () => Promise<unknown>) => Array.from({ length: POOL }, work);
    await Promise.all(all(() => db.execute(sql`SELECT pg_sleep(0.1)`)));
    expect(wire.goSilent()).toBe(POOL);

    const reason = { cause: { message: 'the database has gone silent' } };
    const stuck = all(() => db.transaction((tx) => tx.execute(sql`SELECT 1`)));
    await Promise.all(stuck.map((one) => expect(one).rejects.toMatchObject(reason)));
    await expect(db.execute(sql`SELECT 1`)).resolves.toBeDefined();
  });
});
