import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const profiles = pgTable('profiles', {
  /** The account in auth. No foreign key: it lives in another database. */
  accountId: uuid().primaryKey(),
  displayName: text().notNull(),
  locale: text().notNull().default('ro'),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
