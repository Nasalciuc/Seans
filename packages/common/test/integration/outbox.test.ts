import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runInContext } from '../../src/context.js';
import { createDatabase, type DatabaseHandle } from '../../src/db.js';
import { EventBus } from '../../src/events.js';
import { outboxOldest } from '../../src/metrics.js';
import { addToOutbox, OutboxRelay, outbox } from '../../src/outbox.js';
import { createTestBroker, createTestDatabase, eventually, testLogger } from '../../src/testing.js';

const film = { filmId: 'f-1', slug: 'sintel', releaseAt: undefined, version: 1 };
const rating = { filmId: 'f-1', votes: 7, average: 8, weighted: 7, version: 1 };

describe('outbox', () => {
  const received: { id: string; slug: string; traceId: string | undefined }[] = [];
  let handle: DatabaseHandle<{ outbox: typeof outbox }>;
  let broker: Awaited<ReturnType<typeof createTestBroker>>;
  let bus: EventBus;
  /** Closed at the end, the last first, also when only a part of it could be opened. */
  const opened = new AsyncDisposableStack();
  afterAll(() => opened.disposeAsync());
  /** The same, for one test. */
  let openedNow: AsyncDisposableStack;
  afterEach(() => openedNow.disposeAsync());

  const connectAs = (service: string, url = broker.url) => {
    const created = new EventBus(url, service, testLogger);
    openedNow.defer(() => created.close());
    return created;
  };

  beforeAll(async () => {
    const database = await createTestDatabase();
    opened.defer(database.drop);
    handle = createDatabase({
      url: database.url,
      schema: { outbox },
      name: 'test',
      logger: testLogger,
    });
    opened.defer(() => handle.pool.end());
    await handle.db.execute(sql`
      CREATE TABLE outbox (
        id uuid PRIMARY KEY DEFAULT uuidv7(), "type" text NOT NULL, data jsonb NOT NULL,
        trace_id text, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        locked_until timestamptz,
        published_at timestamptz)`);
  });
  beforeEach(async () => {
    openedNow = new AsyncDisposableStack();
    await handle.db.execute(sql`TRUNCATE outbox`);
    received.length = 0;
    broker = await createTestBroker();
    openedNow.defer(broker.drop);
    bus = connectAs('sender');
    // The only service there is, and it takes nothing but films.
    await connectAs('receiver').subscribe(
      {
        'catalog.film.published': async ({ id, data, traceId }) => {
          received.push({ id, slug: data.slug, traceId });
        },
      },
      { prefetch: 1 },
    );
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
    await relay().publishBatch();
    expect(await pending()).toBe(1);
    await eventually(async () => expect(received).toMatchObject([{ slug: 'sintel' }]));

    const votes: number[] = [];
    await connectAs('late').subscribe({
      'rating.film.updated': async ({ data }) => {
        votes.push(data.votes);
      },
    });
    await endLease();
    await relay().publishBatch();
    expect(await pending()).toBe(0);
    await eventually(async () => expect(votes).toEqual([7]));
  });

  it('gets to the others however many wait in front of them', async () => {
    await handle.db.execute(sql`INSERT INTO outbox ("type", data)
      SELECT 'rating.film.updated', '{}' FROM generate_series(1, 250)`);
    await addToOutbox(handle.db, 'catalog.film.published', film);
    const background = relay();
    background.start();
    try {
      await eventually(async () => expect(received).toHaveLength(1), 1000);
    } finally {
      await background.stop();
    }
    // One of them was enough to know. The rest were not even taken.
    const { rows } = await handle.db.execute(sql`SELECT FROM outbox WHERE locked_until IS NULL`);
    expect([rows.length, await pending()]).toEqual([150, 250]);
  });

  it('stops after the batch in work, however many are left', async () => {
    await handle.db.execute(sql`INSERT INTO outbox ("type", data)
      SELECT 'catalog.film.published', '{"slug":"sintel"}' FROM generate_series(1, 350)`);
    const background = relay();
    background.start();
    await background.stop();
    expect(await pending()).toBe(250);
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

  it('remembers which request an event comes from', async () => {
    await runInContext({ requestId: 'req-1' }, () =>
      addToOutbox(handle.db, 'catalog.film.published', film),
    );
    await relay().publishBatch();
    await eventually(async () => expect(received).toMatchObject([{ traceId: 'req-1' }]));
  });

  it('keeps an event while the broker is down, and sends it after the lease runs out', async () => {
    await addToOutbox(handle.db, 'catalog.film.published', film);
    const cutOff = connectAs('sender', 'amqp://127.0.0.1:1');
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
