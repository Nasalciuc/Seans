import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase, type DatabaseHandle } from '../../src/db.js';
import type { EventBus } from '../../src/events.js';
import { addToOutbox, OutboxRelay, outbox } from '../../src/outbox.js';
import { createTestDatabase, testLogger } from '../../src/testing.js';

const film = { filmId: 'f-1', slug: 'sintel', releaseAt: undefined };

describe('outbox', () => {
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
        occurred_at timestamptz NOT NULL DEFAULT now(), locked_until timestamptz,
        published_at timestamptz)`);
  });
  beforeEach(() => handle.db.execute(sql`TRUNCATE outbox`));
  afterAll(async () => {
    await handle.pool.end();
    await drop();
  });

  const fakeBus = (publishEncoded: EventBus['publishEncoded']) =>
    ({ publishEncoded }) as unknown as EventBus;
  const relay = (publish: EventBus['publishEncoded']) =>
    new OutboxRelay(handle.db, fakeBus(publish), testLogger);
  const pending = async () =>
    (await handle.db.select().from(outbox).where(sql`published_at IS NULL`)).length;

  it('saves the event only if the transaction commits', async () => {
    const work = handle.db.transaction(async (tx) => {
      await addToOutbox(tx, 'catalog.film.published', film);
      throw new Error('changed my mind');
    });
    await expect(work).rejects.toThrow();
    expect(await pending()).toBe(0);
  });

  it('publishes in order and marks what was sent', async () => {
    for (const slug of ['a', 'b', 'c']) {
      await addToOutbox(handle.db, 'catalog.film.published', { ...film, slug });
    }
    const sent: unknown[] = [];
    await relay(async (_type, data) => {
      sent.push((data as { slug: string }).slug);
    }).publishBatch();
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(await pending()).toBe(0);
  });

  it('keeps an event the broker refused, and sends it after the lease runs out', async () => {
    await addToOutbox(handle.db, 'catalog.film.published', film);
    const refuse = vi.fn().mockRejectedValue(new Error('broker away'));
    await expect(relay(refuse).publishBatch()).rejects.toThrow('broker away');
    expect(await pending()).toBe(1);

    const accept = vi.fn().mockResolvedValue(undefined);
    await relay(accept).publishBatch();
    expect(accept).not.toHaveBeenCalled();
    await handle.db.execute(sql`UPDATE outbox SET locked_until = now() - interval '1 second'`);
    await relay(accept).publishBatch();
    expect(accept).toHaveBeenCalledTimes(1);
    expect(await pending()).toBe(0);
  });

  it('never gives the same event to two relays at once', async () => {
    for (let i = 0; i < 150; i++) await addToOutbox(handle.db, 'catalog.film.published', film);
    const seen: string[] = [];
    const slow: EventBus['publishEncoded'] = async (_t, _d, options) => {
      seen.push(options?.id ?? '');
      await new Promise((resolve) => setTimeout(resolve, 1));
    };
    await Promise.all([relay(slow).publishBatch(), relay(slow).publishBatch()]);
    expect(seen).toHaveLength(150);
    expect(new Set(seen).size).toBe(150);
  });
});
