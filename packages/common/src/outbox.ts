import { asc, inArray, lt, sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Database, Executor } from './db.js';
import { type EventBus, type EventData, type EventType, encodeEvent } from './events.js';
import type { Logger } from './logger.js';
import { outboxOldest } from './metrics.js';
import { Periodic } from './periodic.js';

/** Re-exported by the schema of every service whose events must not be lost. */
export const outbox = pgTable(
  'outbox',
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    type: text().$type<EventType>().notNull(),
    data: jsonb().notNull(),
    occurredAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp({ withTimezone: true }),
    publishedAt: timestamp({ withTimezone: true }),
  },
  (table) => [index('outbox_pending').on(table.id).where(sql`${table.publishedAt} IS NULL`)],
);

/** Call it inside the transaction that changes the data: both are saved, or neither is. */
export async function addToOutbox<T extends EventType>(
  tx: Executor,
  type: T,
  data: EventData<T>,
): Promise<void> {
  await tx.insert(outbox).values({ type, data: encodeEvent(type, data) });
}

const BATCH = 100;
const LEASE_SECONDS = 30;
const KEEP_DAYS = 14;

/**
 * Moves events from the table to the broker.
 *
 * Rows are leased in one short transaction, published with no transaction open, then marked.
 * If the process dies in between, the lease runs out and the event is sent again: consumers
 * already tolerate duplicates.
 */
export class OutboxRelay {
  private readonly job: Periodic;

  constructor(
    private readonly db: Database,
    private readonly bus: EventBus,
    logger: Logger,
  ) {
    this.job = new Periodic('outbox', 500, () => this.drain(), logger);
  }

  start(): void {
    this.job.start();
  }

  stop(): Promise<void> {
    return this.job.stop();
  }

  private async drain(): Promise<void> {
    while ((await this.publishBatch()) === BATCH);
  }

  async publishBatch(): Promise<number> {
    const leased = await this.db
      .update(outbox)
      .set({ lockedUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
      .where(
        inArray(
          outbox.id,
          this.db
            .select({ id: outbox.id })
            .from(outbox)
            .where(
              sql`${outbox.publishedAt} IS NULL AND (${outbox.lockedUntil} IS NULL OR ${outbox.lockedUntil} < now())`,
            )
            .orderBy(asc(outbox.id))
            .limit(BATCH)
            .for('update', { skipLocked: true }),
        ),
      )
      .returning();

    leased.sort((a, b) => (a.id < b.id ? -1 : 1));
    outboxOldest.set(leased[0] ? (Date.now() - leased[0].occurredAt.getTime()) / 1000 : 0);

    const published: string[] = [];
    try {
      for (const row of leased) {
        await this.bus.publishEncoded(row.type, row.data, {
          id: row.id,
          occurredAt: row.occurredAt,
        });
        published.push(row.id);
      }
    } finally {
      if (published.length > 0) {
        await this.db
          .update(outbox)
          .set({ publishedAt: sql`now()` })
          .where(inArray(outbox.id, published));
      }
    }
    return leased.length;
  }

  /** Published events are kept for two weeks, in case a consumer has to be fed again. */
  async deleteOld(): Promise<void> {
    await this.db
      .delete(outbox)
      .where(lt(outbox.publishedAt, sql`now() - make_interval(days => ${KEEP_DAYS})`));
  }
}
