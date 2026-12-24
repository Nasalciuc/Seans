import { sql } from 'drizzle-orm';
import { index, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const accountRole = pgEnum('account_role', ['user', 'admin']);

/** The only place where an email address lives. */
export const accounts = pgTable('accounts', {
  id: uuid().primaryKey().default(sql`uuidv7()`),
  email: text().notNull().unique(),
  role: accountRole().notNull().default('user'),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    /** Which refresh token is the current one. Grows at every rotation. */
    generation: integer().notNull().default(0),
    userAgent: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    rotatedAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (table) => [
    index('sessions_open').on(table.accountId).where(sql`${table.revokedAt} IS NULL`),
    index('sessions_revoked').on(table.revokedAt).where(sql`${table.revokedAt} IS NOT NULL`),
    index('sessions_expiry').on(table.expiresAt),
  ],
);
