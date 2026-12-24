import { Socket } from 'node:net';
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

/** Longer than any statement may take, so a server that is only busy has answered by then. */
const SILENCE_MS = 5000;

/**
 * A server can go away without closing the connection. Nothing would tell us for a quarter of an
 * hour, and five questions without an answer are the whole pool.
 */
function openSocket(): Socket {
  const socket = new Socket();
  socket.setTimeout(SILENCE_MS, () => socket.destroy(new Error('the database has gone silent')));
  return socket;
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
    stream: openSocket,
    // Closed before its silence would look like that of a server that has gone away.
    idleTimeoutMillis: 4000,
    // Nothing on a request path may run longer than this.
    statement_timeout: 2000,
    idle_in_transaction_session_timeout: 5000,
  });
  // A connection cut by the server must not take the process down: not an idle one, and not one
  // in the middle of a transaction, which fails by itself at its next question.
  pool.on('error', (err) => options.logger.error({ err }, 'idle database connection failed'));
  pool.on('connect', (client) => client.on('error', () => {}));

  const settings = { schema: options.schema, casing: 'snake_case' } as const;
  const db = drizzle(pool, settings);
  // Drizzle does not give back a connection that fails at BEGIN. After five of them the pool would
  // be empty for good, so here it only borrows the connection.
  db.transaction = async (work, config) => {
    const client = await pool.connect();
    try {
      return await drizzle(client, settings).transaction(work, config);
    } finally {
      client.release();
    }
  };
  return { db, pool };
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
