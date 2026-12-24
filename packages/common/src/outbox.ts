import { and, asc, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { currentContext } from './context.js';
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
    /** Of the request that wrote it. By the time it is sent, that one is over. */
    traceId: text(),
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
  const traceId = currentContext()?.requestId;
  await tx.insert(outbox).values({ type, data: encodeEvent(type, data), traceId });
}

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
  private stopping = false;
  /** Types that no service takes yet, and when to try them again. */
  private readonly notTaken = new Map<EventType, number>();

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

  /** The batch in work is finished. The next ones are left for whoever comes after us. */
  stop(): Promise<void> {
    this.stopping = true;
    return this.job.stop();
  }

  private async drain(): Promise<void> {
    while (!this.stopping && (await this.publishBatch()) === BATCH);
  }

  /** Returns how many it took. If that is less than a batch, there is nothing left to take now. */
  async publishBatch(): Promise<number> {
    await this.measure();
    for (const [type, until] of this.notTaken) if (until < Date.now()) this.notTaken.delete(type);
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
              and(
                isNull(outbox.publishedAt),
                or(isNull(outbox.lockedUntil), lt(outbox.lockedUntil, sql`now()`)),
                notInArray(outbox.type, [...this.notTaken.keys()]),
              ),
            )
            .orderBy(asc(outbox.id))
            .limit(BATCH)
            .for('update', { skipLocked: true }),
        ),
      )
      .returning();

    leased.sort((a, b) => (a.id < b.id ? -1 : 1));

    const published: string[] = [];
    try {
      for (const { id, type, data, occurredAt, traceId } of leased) {
        if (this.notTaken.has(type)) continue;
        try {
          const options = { id, occurredAt, traceId: traceId ?? undefined };
          await this.bus.publishEncoded(type, data, options);
          published.push(id);
        } catch (error) {
          if (!(error instanceof NoQueueError)) throw error;
          // Not a failure of ours. All events of this type wait as long as this one's lease.
          this.notTaken.set(type, Date.now() + LEASE_SECONDS * 1000);
          this.logger.warn({ type }, 'no service takes this event yet');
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
