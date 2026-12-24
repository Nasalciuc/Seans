import { index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** What was sent because of which event. No address and no content: those are not ours to keep. */
export const deliveries = pgTable(
  'deliveries',
  {
    eventId: uuid().notNull(),
    channel: text().notNull(),
    template: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Someone is sending it, and has until then. */
    claimedUntil: timestamp({ withTimezone: true }),
    sentAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.channel] }),
    index('deliveries_age').on(table.createdAt),
  ],
);
