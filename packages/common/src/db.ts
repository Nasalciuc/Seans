import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { z } from 'zod';
import { loadConfig } from './config.js';
import type { Logger } from './logger.js';

export type Database<S extends Record<string, unknown> = Record<string, unknown>> =
  NodePgDatabase<S>;

/** Accepts the database or a transaction opened on it. */
export type Executor = Pick<Database, 'execute' | 'insert' | 'update' | 'delete' | 'select'>;

export interface DatabaseHandle<S extends Record<string, unknown>> {
  db: Database<S>;
  pool: Pool;
}

export function createDatabase<S extends Record<string, unknown>>(options: {
  url: string;
  schema: S;
  name: string;
  logger: Logger;
  maxConnections?: number;
}): DatabaseHandle<S> {
  const pool = new Pool({
    connectionString: options.url,
    application_name: options.name,
    max: options.maxConnections ?? 5,
    connectionTimeoutMillis: 2000,
    // Nothing on a request path may run longer than this.
    statement_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  // An idle connection cut by the server must not take the process down.
  pool.on('error', (err) => options.logger.error({ err }, 'idle database connection failed'));
  return { db: drizzle(pool, { schema: options.schema, casing: 'snake_case' }), pool };
}

/**
 * Applies pending migrations and exits. Runs before the service starts, with a role that
 * owns the schema; the service itself connects with one that can only read and write rows.
 */
export async function runMigrations(folder: string, url = migrateUrl()): Promise<void> {
  const client = new Client({ connectionString: url, application_name: 'migrate' });
  await client.connect();
  try {
    await migrate(drizzle(client), { migrationsFolder: folder });
  } finally {
    await client.end();
  }
}

const migrateUrl = () =>
  loadConfig(z.object({ MIGRATE_DATABASE_URL: z.string().min(1) })).MIGRATE_DATABASE_URL;

export const isUniqueViolation = (error: unknown, constraint?: string): boolean => {
  const cause = (error as { cause?: unknown }).cause ?? error;
  const { code, constraint: name } = cause as { code?: string; constraint?: string };
  return code === '23505' && (constraint === undefined || constraint === name);
};
