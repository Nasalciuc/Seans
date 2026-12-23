import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../../src/db.js';
import { EventBus } from '../../src/events.js';
import { outboxOldest } from '../../src/metrics.js';
import { addToOutbox, OutboxRelay, outbox } from '../../src/outbox.js';
import {
  createTestDatabase,
  deleteQueues,
  eventually,
  testLogger,
  testUrls,
  uniqueName,
  withBroker,
} from '../../src/testing.js';

const film = { filmId: 'f-1', slug: 'sintel', releaseAt: undefined };
const rating = { filmId: 'f-1', votes: 7, average: 8, weighted: 7 };

describe('outbox', () => {
  /** Events of these tests only: other tests use the same broker. */
  const options = { exchange: uniqueName('events') };
  const bus = new EventBus(testUrls.rabbitmq, uniqueName('sender'), testLogger, options);
  /** Connected to nothing, like a bus whose broker is down. */
  const cutOff = new EventBus('amqp://127.0.0.1:1', uniqueName('sender'), testLogger, options);
  /** The only service there is, and it takes nothing but films. */
  const service = uniqueName('receiver');
  const receiver = new EventBus(testUrls.rabbitmq, service, testLogger, options);
  const received: { id: string; slug: string }[] = [];
  let handle: DatabaseHandle<{ outbox: typeof outbox }>;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const database = await createTestDatabase();
    drop = database.drop;
    handle = createDatabase({
      url: database.url,
      schema: { outbox },
      name: 'test',
      logger: testLogger,
    });
    await handle.db.execute(sql`
      CREATE TABLE outbox (
        id uuid PRIMARY KEY DEFAULT uuidv7(), "type" text NOT NULL, data jsonb NOT NULL,
        occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(), locked_until timestamptz,
        published_at timestamptz)`);
    await receiver.subscribe(
      {
        'catalog.film.published': async ({ id, data }) => {
          received.push({ id, slug: data.slug });
        },
      },
      { prefetch: 1 },
    );
  });
  beforeEach(async () => {
    received.length = 0;
    await handle.db.execute(sql`TRUNCATE outbox`);
  });
  afterAll(async () => {
    await Promise.all([bus.close(), cutOff.close(), receiver.close()]);
    await deleteQueues(service);
    await withBroker((channel) => channel.deleteExchange(options.exchange));
    await handle.pool.end();
    await drop();
  });

  const relay = (through = bus) => new OutboxRelay(handle.db, through, testLogger);
  const pending = async () =>
    (await handle.db.select().from(outbox).where(sql`published_at IS NULL`)).length;
  const endLease = () =>
    handle.db.execute(sql`UPDATE outbox SET locked_until = now() - interval '1 second'`);

  it('saves the event only if the transaction commits', async () => {
    const work = handle.db.transaction(async (tx) => {
      await addToOutbox(tx, 'catalog.film.published', film);
      throw new Error('changed my mind');
    });
    await expect(work).rejects.toThrow();
    expect(await pending()).toBe(0);
  });

  it('keeps an event that no service takes yet, without holding up the others', async () => {
    await addToOutbox(handle.db, 'rating.film.updated', rating);
    await addToOutbox(handle.db, 'catalog.film.published', film);
    await expect(relay().publishBatch()).rejects.toThrow('no queue takes rating.film.updated');
    expect(await pending()).toBe(1);
    await eventually(async () => expect(received).toMatchObject([{ slug: 'sintel' }]));

    const name = uniqueName('late');
    const late = new EventBus(testUrls.rabbitmq, name, testLogger, options);
    const votes: number[] = [];
    await late.subscribe({
      'rating.film.updated': async ({ data }) => {
        votes.push(data.votes);
      },
    });
    await endLease();
    await relay().publishBatch();
    expect(await pending()).toBe(0);
    await eventually(async () => expect(votes).toEqual([7]));
    await late.close();
    await deleteQueues(name);
  });

  it('publishes in order and marks what was sent', async () => {
    const slugs = ['a', 'b', 'c'];
    for (const slug of slugs) {
      await addToOutbox(handle.db, 'catalog.film.published', { ...film, slug });
    }
    await relay().publishBatch();
    expect(await pending()).toBe(0);
    await eventually(async () => expect(received.map((event) => event.slug)).toEqual(slugs));
  });

  it('keeps an event while the broker is down, and sends it after the lease runs out', async () => {
    await addToOutbox(handle.db, 'catalog.film.published', film);
    await expect(relay(cutOff).publishBatch()).rejects.toThrow();
    expect(await pending()).toBe(1);

    // Still leased: whoever took it may be about to send it.
    await relay().publishBatch();
    expect(await pending()).toBe(1);
    await endLease();
    await relay().publishBatch();
    expect(await pending()).toBe(0);
    await eventually(async () => expect(received).toHaveLength(1));
  });

  it('shows how long the oldest event has been waiting, leased or not', async () => {
    const age = async () => (await outboxOldest.get()).values[0]?.value;
    await relay().publishBatch();
    expect(await age()).toBe(0);

    await addToOutbox(handle.db, 'catalog.film.published', film);
    await handle.db.execute(sql`UPDATE outbox SET
      occurred_at = now() - interval '1 hour', locked_until = now() + interval '1 minute'`);
    await relay().publishBatch();
    expect(await age()).toBeCloseTo(3600, -2);
  });

  it('never gives the same event to two relays at once', async () => {
    for (let i = 0; i < 150; i++) await addToOutbox(handle.db, 'catalog.film.published', film);
    await Promise.all([relay().publishBatch(), relay().publishBatch()]);
    expect(await pending()).toBe(0);
    await eventually(async () => expect(received).toHaveLength(150));
    expect(new Set(received.map((event) => event.id)).size).toBe(150);
  });
});
