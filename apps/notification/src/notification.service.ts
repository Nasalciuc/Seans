import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { EventBus, type EventEnvelope } from '@seans/common/events';
import { InjectDb, InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { Periodic } from '@seans/common/periodic';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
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
   * email is claimed first, then sent with no transaction open. SMTP leaves one gap: if the process
   * dies between sending and saving that it did, or stands still for longer than its claim, the
   * person gets a second copy. For a login code that is the better mistake.
   */
  private async sendCode({ id, data }: EventEnvelope<'auth.otp.requested'>): Promise<void> {
    const { email, code, locale, expiresAt } = data;
    const claim = await this.claim(id, 'otp');
    if (!claim) return;
    // Only now: the queue and the database have taken their time.
    if (expiresAt && expiresAt < new Date()) {
      this.logger.warn({ eventId: id }, 'the code expired before it could be sent');
      // Another copy of the event would wait for us.
      await this.giveUp(id, claim);
      return;
    }
    try {
      await this.mailer.send(id, otpMail(email, code, locale));
    } catch (error) {
      // If this fails too, the claim runs out by itself.
      await this.giveUp(id, claim).catch(() => {});
      throw error;
    }
    await this.markSent(id);
  }

  /**
   * Never fails: the email has left, and if the event came back, it would be sent again. The
   * second try is for a lost connection. If that one fails too, only the log knows of the email.
   */
  private async markSent(eventId: string): Promise<void> {
    const save = async () => {
      await this.db.update(deliveries).set({ sentAt: sql`now()` }).where(emailFor(eventId));
    };
    await save()
      .catch(save)
      .catch((err) => this.logger.error({ err, eventId }, 'an email was sent, but not marked so'));
  }

  /**
   * Until when the email is ours, as the database writes it. Null if it was sent already. Fails,
   * to be tried again later, if someone is sending it now.
   */
  private async claim(eventId: string, template: string): Promise<string | null> {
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
      .returning({ until: sql<string>`${deliveries.claimedUntil}::text` });
    if (claimed[0]) return claimed[0].until;

    const [known] = await this.db.select().from(deliveries).where(emailFor(eventId));
    if (known?.sentAt) return null;
    throw new Error('another instance is sending this email');
  }

  /** Only our own claim. If it ran out meanwhile, someone else may be sending the email by now. */
  private async giveUp(eventId: string, claim: string): Promise<void> {
    const isOurs = sql`${deliveries.claimedUntil} = ${claim}::timestamptz`;
    await this.db
      .update(deliveries)
      .set({ claimedUntil: null })
      .where(and(emailFor(eventId), isOurs));
  }

  private async deleteOld(): Promise<void> {
    await this.db
      .delete(deliveries)
      .where(sql`${deliveries.createdAt} < now() - interval '90 days'`);
  }
}

const emailFor = (eventId: string) =>
  and(eq(deliveries.eventId, eventId), eq(deliveries.channel, 'email'));
