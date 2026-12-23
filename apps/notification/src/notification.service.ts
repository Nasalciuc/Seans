import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { EventBus, type EventEnvelope } from '@seans/common/events';
import { InjectDb, InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { Periodic } from '@seans/common/periodic';
import { and, eq, sql } from 'drizzle-orm';
import { type Mail, Mailer } from './mailer.js';
import { deliveries } from './schema.js';
import { otpMail } from './templates.js';

const HOUR_MS = 60 * 60 * 1000;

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

  private async sendCode(event: EventEnvelope<'auth.otp.requested'>): Promise<void> {
    const { email, code, locale, expiresAt } = event.data;
    if (expiresAt && expiresAt < new Date()) {
      this.logger.warn({ eventId: event.id }, 'the code expired before it could be sent');
      return;
    }
    await this.deliverOnce(event.id, 'otp', otpMail(email, code, locale));
  }

  /**
   * The same event twice is one email. If the process dies after sending and before saving
   * that it did, the person gets a second copy: for a login code that is the better mistake.
   */
  private async deliverOnce(eventId: string, template: string, mail: Mail): Promise<void> {
    const delivery = and(eq(deliveries.eventId, eventId), eq(deliveries.channel, 'email'));
    await this.db
      .insert(deliveries)
      .values({ eventId, channel: 'email', template })
      .onConflictDoNothing();
    const [known] = await this.db.select().from(deliveries).where(delivery);
    if (known?.sentAt) return;
    await this.mailer.send(mail);
    await this.db.update(deliveries).set({ sentAt: sql`now()` }).where(delivery);
  }

  private async deleteOld(): Promise<void> {
    await this.db
      .delete(deliveries)
      .where(sql`${deliveries.createdAt} < now() - interval '90 days'`);
  }
}
