import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { EventBus, type EventEnvelope } from '@seans/common/events';
import { InjectDb, InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { Periodic } from '@seans/common/periodic';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { Mailer } from './mailer.js';
import { deliveries } from './schema.js';
import { otpMail } from './templates.js';

const HOUR_MS = 60 * 60 * 1000;
/** Longer than a send takes, shorter than a person waits before asking for another code. */
const CLAIM_SECONDS = 30;

@Injectable()
export class NotificationService implements OnModuleInit, OnApplicationShutdown {
  private readonly cleanup: Periodic;

  constructor(
    @InjectDb() private readonly db: Database,
    @InjectLogger() private readonly logger: Logger,
    private readonly bus: EventBus,
    private readonly mailer: Mailer,
  ) {
    this.cleanup = new Periodic('old-deliveries', HOUR_MS, () => this.deleteOld(), logger);
  }

  async onModuleInit(): Promise<void> {
    await this.bus.subscribe({ 'auth.otp.requested': (event) => this.sendCode(event) });
    this.cleanup.start();
  }

  onApplicationShutdown(): Promise<void> {
    return this.cleanup.stop();
  }

  /**
   * The same event twice is one email, even when two instances get it at the same moment: the
   * email is claimed first, then sent with no transaction open. If the process dies after
   * sending and before saving that it did, the person gets a second copy: for a login code that
   * is the better mistake.
   */
  private async sendCode({ id, data }: EventEnvelope<'auth.otp.requested'>): Promise<void> {
    const { email, code, locale, expiresAt } = data;
    if (!(await this.claim(id, 'otp'))) return;
    // Only now: the queue and the database have taken their time.
    if (expiresAt && expiresAt < new Date()) {
      this.logger.warn({ eventId: id }, 'the code expired before it could be sent');
      return;
    }
    try {
      await this.mailer.send(otpMail(email, code, locale));
    } catch (error) {
      // If this fails too, the claim runs out by itself.
      await this.update(id, { claimedUntil: null }).catch(() => {});
      throw error;
    }
    await this.update(id, { sentAt: sql`now()` });
  }

  /** False if it was sent already. Fails, to be tried again later, if someone is sending it now. */
  private async claim(eventId: string, template: string): Promise<boolean> {
    const claimedUntil = sql`now() + make_interval(secs => ${CLAIM_SECONDS})`;
    const claimed = await this.db
      .insert(deliveries)
      .values({ eventId, channel: 'email', template, claimedUntil })
      .onConflictDoUpdate({
        target: [deliveries.eventId, deliveries.channel],
        set: { claimedUntil },
        setWhere: and(
          isNull(deliveries.sentAt),
          or(isNull(deliveries.claimedUntil), lt(deliveries.claimedUntil, sql`now()`)),
        ),
      })
      .returning({ eventId: deliveries.eventId });
    if (claimed.length > 0) return true;

    const [known] = await this.db.select().from(deliveries).where(emailFor(eventId));
    if (known?.sentAt) return false;
    throw new Error('another instance is sending this email');
  }

  private update(eventId: string, changes: PgUpdateSetSource<typeof deliveries>) {
    return this.db.update(deliveries).set(changes).where(emailFor(eventId));
  }

  private async deleteOld(): Promise<void> {
    await this.db
      .delete(deliveries)
      .where(sql`${deliveries.createdAt} < now() - interval '90 days'`);
  }
}

const emailFor = (eventId: string) =>
  and(eq(deliveries.eventId, eventId), eq(deliveries.channel, 'email'));
