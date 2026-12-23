import { asc, inArray, isNull, lt, sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { Database, Executor } from './db.js';
import {
  type EventBus,
  type EventData,
  type EventType,
  encodeEvent,
  NoQueueError,
} from './events.js';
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
    /** Not `now()`, which is when the transaction began: of two, the last to begin may end first. */
    occurredAt: timestamp({ withTimezone: true }).notNull().default(sql`clock_timestamp()`),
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

/** To the microsecond: the same film can be published twice in one millisecond. */
const occurredAt = sql<string>`to_char(${outbox.occurredAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const BATCH = 100;
const LEASE_SECONDS = 30;
const KEEP_DAYS = 14;

/**
 * Moves events from the table to the broker.
 *
 * Rows are leased in one short transaction, published with no transaction open, then marked.
 * If the process dies in between, the lease runs out and the event is sent again: consumers
 * already tolerate duplicates. An event that no service takes yet waits here, and the others do
 * not wait for it.
 */
export class OutboxRelay {
  private readonly job: Periodic;

  constructor(
    private readonly db: Database,
    private readonly bus: EventBus,
    private readonly logger: Logger,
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

  /** Returns how many it took. If that is less than a batch, there is nothing left to take now. */
  async publishBatch(): Promise<number> {
    await this.measure();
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
      .returning({ id: outbox.id, type: outbox.type, data: outbox.data, occurredAt });

    leased.sort((a, b) => (a.id < b.id ? -1 : 1));

    const published: string[] = [];
    const notTaken = new Set<EventType>();
    try {
      for (const { id, type, data, occurredAt } of leased) {
        if (notTaken.has(type)) continue;
        try {
          await this.bus.publishEncoded(type, data, { id, occurredAt });
          published.push(id);
        } catch (error) {
          if (!(error instanceof NoQueueError)) throw error;
          notTaken.add(type);
        }
      }
    } finally {
      if (published.length > 0) {
        await this.db
          .update(outbox)
          .set({ publishedAt: sql`now()` })
          .where(inArray(outbox.id, published));
      }
    }
    // Not a failure of ours: we go on, and look at these again when their lease runs out.
    if (notTaken.size > 0) {
      this.logger.warn({ types: [...notTaken] }, 'no service takes these events yet');
    }
    return leased.length;
  }

  /** Leased or not: an event that could not be published is still waiting. */
  private async measure(): Promise<void> {
    const [oldest] = await this.db
      .select({ occurredAt: outbox.occurredAt })
      .from(outbox)
      .where(isNull(outbox.publishedAt))
      .orderBy(asc(outbox.id))
      .limit(1);
    outboxOldest.set(oldest ? (Date.now() - oldest.occurredAt.getTime()) / 1000 : 0);
  }

  /** Published events are kept for two weeks, in case a consumer has to be fed again. */
  async deleteOld(): Promise<void> {
    await this.db
      .delete(outbox)
      .where(lt(outbox.publishedAt, sql`now() - make_interval(days => ${KEEP_DAYS})`));
  }
}
