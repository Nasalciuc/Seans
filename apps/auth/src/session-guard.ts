import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { InjectDb, InjectLogger, InjectRedisState } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { Periodic } from '@seans/common/periodic';
import type { Redis } from '@seans/common/redis';
import { and, gt, sql } from 'drizzle-orm';
import { sessions } from './schema.js';

/** Set by hand before a release. It works only with an expiry, so nobody can forget it on. */
export const SUSPEND_ROTATION_KEY = 'lever:auth:suspend-rotation';

const POLL_MS = 5000;
/** Read a little further back every time: a change is dated before others can see it. */
const OVERLAP_SECONDS = 60;

/**
 * What a refresh must know without asking anyone: which sessions are closed, and whether
 * tokens may be rotated right now. Both are kept in memory and read again every 5 seconds.
 * If the database is down, the last known answer stays valid and refresh keeps working.
 */
@Injectable()
export class SessionGuard implements OnModuleInit, OnApplicationShutdown {
  private readonly closed = new Map<string, number>();
  /**
   * When the last read began, by the clock of the database, which also dates the changes. Ours
   * may be wrong, or may have stood still with the whole machine.
   */
  private readAt = '-infinity';
  /** The key ends by itself, and so does this, even if nobody can be asked about it any more. */
  private suspendedUntil = 0;
  private readonly job: Periodic;

  constructor(
    @InjectDb() private readonly db: Database,
    @InjectRedisState() private readonly redis: Redis,
    @InjectLogger() logger: Logger,
  ) {
    this.job = new Periodic('session-guard', POLL_MS, () => this.poll(), logger);
  }

  /** The first read must succeed: an empty list would reopen every closed session. */
  async onModuleInit(): Promise<void> {
    await this.poll();
    this.job.start();
  }

  onApplicationShutdown(): Promise<void> {
    return this.job.stop();
  }

  isClosed(sessionId: string): boolean {
    return this.closed.has(sessionId);
  }

  /** This instance knows at once; the others find out at their next read. */
  markClosed(sessionId: string, expiresAt: Date): void {
    this.closed.set(sessionId, expiresAt.getTime());
  }

  get rotationSuspended(): boolean {
    return Date.now() < this.suspendedUntil;
  }

  async poll(): Promise<void> {
    // First, so that the lever works also while the database is down.
    await this.readLever();
    await this.readClosed();
  }

  private async readLever(): Promise<void> {
    // Negative if it is not set, or if it was set without an end.
    const left = await this.redis.pttl(SUSPEND_ROTATION_KEY).catch(() => undefined);
    if (left !== undefined) this.suspendedUntil = Date.now() + left;
  }

  private async readClosed(): Promise<void> {
    const { rows: clock } = await this.db.execute<{ now: string }>(sql`SELECT now()`);
    const since = sql`${this.readAt}::timestamptz - make_interval(secs => ${OVERLAP_SECONDS})`;
    const rows = await this.db
      .select({ id: sessions.id, expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(and(gt(sessions.revokedAt, since), gt(sessions.expiresAt, new Date())));
    for (const row of rows) this.closed.set(row.id, row.expiresAt.getTime());
    this.readAt = clock[0]?.now ?? this.readAt;
    const now = Date.now();
    for (const [id, expiresAt] of this.closed) if (expiresAt < now) this.closed.delete(id);
  }
}
