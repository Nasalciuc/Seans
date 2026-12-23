import { FilmPublished, FilmRatingUpdated, OtpRequested } from '@seans/contracts/events';
import { type AmqpConnectionManager, type ChannelWrapper, connect } from 'amqp-connection-manager';
import type { Channel, ConsumeMessage } from 'amqplib';
import { currentContext, runInContext } from './context.js';
import type { Logger } from './logger.js';
import { eventsConsumed, eventsPublished } from './metrics.js';

/* ------------------------------------------------------------ registry -- */

/** Every event that exists. The type is also the routing key. */
export interface Events {
  'auth.otp.requested': OtpRequested;
  'catalog.film.published': FilmPublished;
  'rating.film.updated': FilmRatingUpdated;
}

export type EventType = keyof Events;
export type EventData<T extends EventType> = Events[T];

interface Codec<T> {
  fromJSON(value: unknown): T;
  toJSON(message: T): unknown;
}

const codecs: { [T in EventType]: Codec<Events[T]> } = {
  'auth.otp.requested': OtpRequested,
  'catalog.film.published': FilmPublished,
  'rating.film.updated': FilmRatingUpdated,
};

export interface EventEnvelope<T extends EventType = EventType> {
  id: string;
  type: T;
  occurredAt: string;
  producer: string;
  traceId?: string | undefined;
  version: 1;
  data: EventData<T>;
}

export function encodeEvent<T extends EventType>(type: T, data: EventData<T>): unknown {
  return (codecs[type] as Codec<EventData<T>>).toJSON(data);
}

function decodeEnvelope(content: Buffer): EventEnvelope {
  const raw = JSON.parse(content.toString('utf8')) as Record<string, unknown>;
  const codec = codecs[raw.type as EventType];
  if (!codec || typeof raw.id !== 'string') throw new PermanentError('unknown_event');
  return { ...raw, data: codec.fromJSON(raw.data) } as unknown as EventEnvelope;
}

/** Retrying will not help: the message goes straight to the dead-letter queue. */
export class PermanentError extends Error {
  override readonly name = 'PermanentError';
}

/* ----------------------------------------------------------------- bus -- */

const EXCHANGE = 'seans.events';
const PUBLISH_TIMEOUT_MS = 1000;
/** Pauses between attempts. After the last one, the message is dead. */
export const RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 120_000, 600_000];

const QUORUM = { 'x-queue-type': 'quorum' };

export type EventHandlers = {
  [T in EventType]?: (event: EventEnvelope<T>) => Promise<void>;
};

export interface PublishOptions {
  id?: string;
  occurredAt?: Date;
  /** The broker drops the message after this long: a code that has expired is not worth sending. */
  expiresInMs?: number;
}

/**
 * RabbitMQ behind two methods.
 *
 * Publishing resolves only when the broker has the message on disk. Consuming confirms a
 * message only after its handler finished, so handlers must tolerate seeing one twice.
 */
export class EventBus {
  private readonly connection: AmqpConnectionManager;
  private readonly publisher: ChannelWrapper;
  private readonly consumers: ChannelWrapper[] = [];

  constructor(
    url: string,
    private readonly service: string,
    private readonly logger: Logger,
    private readonly retryDelaysMs: readonly number[] = RETRY_DELAYS_MS,
  ) {
    this.connection = connect([url], { heartbeatIntervalInSeconds: 15, reconnectTimeInSeconds: 2 });
    this.connection.on('disconnect', ({ err }) => logger.warn({ err }, 'broker disconnected'));
    this.publisher = this.connection.createChannel({
      name: `${service}.publisher`,
      confirm: true,
      publishTimeout: PUBLISH_TIMEOUT_MS,
      setup: (channel: Channel) => channel.assertExchange(EXCHANGE, 'topic', { durable: true }),
    });
    this.publisher.on('error', (err) => logger.error({ err }, 'publisher channel error'));
  }

  isConnected(): boolean {
    return this.connection.isConnected();
  }

  async publish<T extends EventType>(
    type: T,
    data: EventData<T>,
    options: PublishOptions = {},
  ): Promise<void> {
    await this.publishEncoded(type, encodeEvent(type, data), options);
  }

  /** For the outbox, which stores events already encoded. */
  async publishEncoded(
    type: EventType,
    data: unknown,
    options: PublishOptions = {},
  ): Promise<void> {
    const envelope = {
      id: options.id ?? crypto.randomUUID(),
      type,
      occurredAt: (options.occurredAt ?? new Date()).toISOString(),
      producer: this.service,
      traceId: currentContext()?.requestId,
      version: 1,
      data,
    };
    try {
      await this.publisher.publish(EXCHANGE, type, Buffer.from(JSON.stringify(envelope)), {
        contentType: 'application/json',
        messageId: envelope.id,
        persistent: true,
        ...(options.expiresInMs && { expiration: options.expiresInMs }),
      });
      eventsPublished.inc({ type, outcome: 'ok' });
    } catch (error) {
      eventsPublished.inc({ type, outcome: 'failed' });
      throw error;
    }
  }

  /**
   * One durable queue per service, bound to the events it handles. Instances of the same
   * service share it; every service gets its own copy of an event.
   */
  async subscribe(handlers: EventHandlers, options: { prefetch?: number } = {}): Promise<void> {
    const queue = this.service;
    const dead = `${queue}.dlq`;
    const retryQueue = (attempt: number) => `${queue}.retry.${attempt + 1}`;

    const channel = this.connection.createChannel({
      name: `${this.service}.consumer`,
      confirm: true,
      setup: async (ch: Channel) => {
        await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
        await ch.assertQueue(dead, { durable: true, arguments: QUORUM });
        await ch.assertQueue(queue, {
          durable: true,
          deadLetterExchange: '',
          deadLetterRoutingKey: dead,
          arguments: QUORUM,
        });
        for (const type of Object.keys(handlers)) await ch.bindQueue(queue, EXCHANGE, type);
        // A message waits in one of these until its time is up, then returns to the main queue.
        for (const [attempt, delay] of this.retryDelaysMs.entries()) {
          await ch.assertQueue(retryQueue(attempt), {
            durable: true,
            messageTtl: delay,
            deadLetterExchange: '',
            deadLetterRoutingKey: queue,
            arguments: QUORUM,
          });
        }
      },
    });
    channel.on('error', (err) => this.logger.error({ err }, 'consumer channel error'));
    this.consumers.push(channel);

    const settle = async (message: ConsumeMessage) => {
      const outcome = await this.handle(message, handlers);
      if (outcome.type !== 'done') {
        const attempt = Number(message.properties.headers?.['x-attempt'] ?? 0);
        const canRetry = outcome.type === 'retry' && attempt < this.retryDelaysMs.length;
        const target = canRetry ? retryQueue(attempt) : dead;
        const event = String(message.fields.routingKey);
        eventsConsumed.inc({ type: event, outcome: canRetry ? 'retried' : 'dead' });
        this.logger[canRetry ? 'warn' : 'error'](
          { err: outcome.error, messageId: message.properties.messageId, attempt, target },
          canRetry ? 'event failed, will retry' : 'event is dead',
        );
        await channel.sendToQueue(target, message.content, {
          contentType: message.properties.contentType,
          messageId: message.properties.messageId,
          persistent: true,
          headers: {
            'x-attempt': attempt + 1,
            'x-error': outcome.error instanceof Error ? outcome.error.message.slice(0, 200) : '',
          },
        });
      }
      channel.ack(message);
    };

    await channel.consume(
      queue,
      (message) => {
        if (!message) return;
        settle(message).catch((err) => {
          // Could not even move it aside: give it back and let the broker decide.
          this.logger.error({ err }, 'could not settle a message');
          channel.nack(message, false, true);
        });
      },
      { prefetch: options.prefetch ?? 10 },
    );
    await channel.waitForConnect();
  }

  private async handle(
    message: ConsumeMessage,
    handlers: EventHandlers,
  ): Promise<{ type: 'done' } | { type: 'retry' | 'dead'; error: unknown }> {
    try {
      const event = decodeEnvelope(message.content);
      const handler = handlers[event.type] as ((e: EventEnvelope) => Promise<void>) | undefined;
      if (!handler) throw new PermanentError(`no_handler_for_${event.type}`);
      await runInContext({ requestId: event.traceId ?? event.id }, () => handler(event));
      eventsConsumed.inc({ type: event.type, outcome: 'ok' });
      return { type: 'done' };
    } catch (error) {
      const permanent = error instanceof PermanentError || error instanceof SyntaxError;
      return { type: permanent ? 'dead' : 'retry', error };
    }
  }

  async close(): Promise<void> {
    for (const channel of this.consumers) await channel.cancelAll();
    await this.connection.close();
  }
}
