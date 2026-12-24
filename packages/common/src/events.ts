import { channel as openChannel } from 'node:diagnostics_channel';
import { FilmPublished, FilmRatingUpdated, OtpRequested } from '@seans/contracts/events';
import { type AmqpConnectionManager, type ChannelWrapper, connect } from 'amqp-connection-manager';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { currentContext, runInContext } from './context.js';
import type { Logger } from './logger.js';
import { eventsConsumed, eventsPublished } from './metrics.js';
import { safeMessage } from './redact.js';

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
  const raw = parseJson(content);
  if (typeof raw?.id !== 'string' || typeof raw.type !== 'string' || !raw.data) {
    throw new PermanentError('not_an_event');
  }
  const codec = codecs[raw.type as EventType];
  if (!codec) throw notForThisVersion(raw.type);
  try {
    return { ...raw, data: codec.fromJSON(raw.data) } as unknown as EventEnvelope;
  } catch {
    throw new PermanentError('not_an_event');
  }
}

function parseJson(content: Buffer): Record<string, unknown> | null {
  try {
    return JSON.parse(content.toString('utf8'));
  } catch {
    throw new PermanentError('not_json');
  }
}

/** Retrying will not help: the message goes straight to the dead-letter queue. */
export class PermanentError extends Error {
  override readonly name = 'PermanentError';
}

/**
 * During a release two versions of a service share its queue, and the older one gets events that
 * only the newer one can take. After a pause they may find it.
 */
const notForThisVersion = (type: string) => new Error(`this version does not take ${type}`);

/** The services that will take it have never started, so none of their queues exists. */
export class NoQueueError extends Error {
  override readonly name = 'NoQueueError';

  constructor(type: EventType) {
    super(`no queue takes ${type} yet`);
  }
}

/* ----------------------------------------------------------------- bus -- */

const EXCHANGE = 'seans.events';
const PUBLISH_TIMEOUT_MS = 1000;
/** Pauses between attempts. After the last one, the message is dead. */
const RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 120_000, 600_000];
/** Long enough to look into it and send it again. Some of them carry an email address. */
const KEEP_DEAD_MS = 14 * 24 * 60 * 60 * 1000;

const QUORUM = { 'x-queue-type': 'quorum' };
/** What leaves such a queue for another one is let go only when the other one has it. */
const HANDS_OVER = {
  ...QUORUM,
  'x-dead-letter-strategy': 'at-least-once',
  'x-overflow': 'reject-publish',
};

export interface EventHandled {
  service: string;
  id: string;
}
/** Says which event a service is done with, to whoever listens: the tests do. */
export const eventHandled = openChannel('seans.event.handled');

export type EventHandlers = {
  [T in EventType]?: (event: EventEnvelope<T>) => Promise<void>;
};

export interface PublishOptions {
  id?: string;
  occurredAt?: Date;
  /** Of the request it comes from, if that one is over by now. */
  traceId?: string | undefined;
}

export interface BusOptions {
  retryDelaysMs?: readonly number[];
}

/**
 * RabbitMQ behind two methods.
 *
 * Publishing resolves only when a queue has the message on disk. Consuming confirms a message
 * only after its handler finished, so handlers must tolerate seeing one twice.
 */
export class EventBus {
  private readonly connection: AmqpConnectionManager;
  private readonly publisher: ChannelWrapper;
  private readonly consumers: ChannelWrapper[] = [];
  private readonly retryDelaysMs: readonly number[];
  /**
   * What is on its way, and whether the broker sent it back because no queue takes it. By attempt
   * and not by event: the outbox may send one again while the first copy is still travelling.
   */
  private readonly onTheWay = new Map<string, { returned: boolean }>();
  private readonly inWork = new Set<Promise<void>>();

  constructor(
    url: string,
    private readonly service: string,
    private readonly logger: Logger,
    { retryDelaysMs = RETRY_DELAYS_MS }: BusOptions = {},
  ) {
    this.retryDelaysMs = retryDelaysMs;
    this.connection = connect([url], { heartbeatIntervalInSeconds: 15, reconnectTimeInSeconds: 2 });
    this.connection.on('disconnect', ({ err }) => logger.warn({ err }, 'broker disconnected'));
    this.publisher = this.connection.createChannel({
      name: `${service}.publisher`,
      confirm: true,
      publishTimeout: PUBLISH_TIMEOUT_MS,
      setup: async (channel: ConfirmChannel) => {
        // The broker sends a message back before it confirms it.
        channel.on('return', ({ properties }) => {
          const attempt = this.onTheWay.get(properties.correlationId);
          if (attempt) attempt.returned = true;
        });
        await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
      },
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
      traceId: options.traceId ?? currentContext()?.requestId,
      version: 1,
      data,
    };
    const correlationId = crypto.randomUUID();
    const attempt = { returned: false };
    this.onTheWay.set(correlationId, attempt);
    try {
      await this.publisher.publish(EXCHANGE, type, Buffer.from(JSON.stringify(envelope)), {
        contentType: 'application/json',
        messageId: envelope.id,
        correlationId,
        type,
        persistent: true,
        mandatory: true,
      });
      if (attempt.returned) throw new NoQueueError(type);
      eventsPublished.inc({ type, outcome: 'ok' });
    } catch (error) {
      eventsPublished.inc({ type, outcome: 'failed' });
      throw error;
    } finally {
      this.onTheWay.delete(correlationId);
    }
  }

  /**
   * One durable queue per service, bound to the events it handles. Instances of the same
   * service share it; every service gets its own copy of an event.
   */
  async subscribe(handlers: EventHandlers, options: { prefetch?: number } = {}): Promise<void> {
    const queue = this.service;
    const dead = `${queue}.dlq`;
    const assertDead = (channel: ConfirmChannel) =>
      channel.assertQueue(dead, { durable: true, messageTtl: KEEP_DEAD_MS, arguments: QUORUM });
    /** A message waits in one of these until its time is up, then returns to the main queue. */
    const assertRetry = (channel: ConfirmChannel, attempt: number) =>
      channel.assertQueue(`${queue}.retry.${attempt + 1}`, {
        durable: true,
        messageTtl: this.retryDelaysMs[attempt],
        deadLetterExchange: '',
        deadLetterRoutingKey: queue,
        arguments: HANDS_OVER,
      });
    // Replaced at every reconnection.
    let current: ConfirmChannel;

    const consumer = this.connection.createChannel({
      name: `${this.service}.consumer`,
      confirm: true,
      setup: async (channel: ConfirmChannel) => {
        current = channel;
        await channel.assertExchange(EXCHANGE, 'topic', { durable: true });
        await assertDead(channel);
        await channel.assertQueue(queue, {
          durable: true,
          deadLetterExchange: '',
          deadLetterRoutingKey: dead,
          arguments: HANDS_OVER,
        });
        for (const type of Object.keys(handlers)) {
          await channel.bindQueue(queue, EXCHANGE, type);
        }
        for (const attempt of this.retryDelaysMs.keys()) await assertRetry(channel, attempt);
      },
    });
    consumer.on('error', (err) => this.logger.error({ err }, 'consumer channel error'));
    this.consumers.push(consumer);

    /** Answers on the channel that brought the message: on another one its number is not ours. */
    const settle = async (channel: ConfirmChannel, message: ConsumeMessage) => {
      const outcome = await this.handle(message, handlers);
      if (outcome.type !== 'done') {
        const attempt = Number(message.properties.headers?.['x-attempt'] ?? 0);
        const canRetry = outcome.type === 'retry' && attempt < this.retryDelaysMs.length;
        // It is there already, unless somebody has deleted it. The broker confirms also what goes
        // nowhere, so the message would be lost.
        const { queue: target } = await (canRetry
          ? assertRetry(channel, attempt)
          : assertDead(channel));
        const { messageId, type } = message.properties;
        eventsConsumed.inc({ type: String(type), outcome: canRetry ? 'retried' : 'dead' });
        this.logger[canRetry ? 'warn' : 'error'](
          { err: outcome.error, messageId, attempt, target },
          canRetry ? 'event failed, will retry' : 'event is dead',
        );
        await moveTo(channel, target, message, {
          'x-attempt': attempt + 1,
          'x-error': outcome.error instanceof Error ? safeMessage(outcome.error).slice(0, 200) : '',
        });
      }
      channel.ack(message);
    };

    await consumer.consume(
      queue,
      (message) => {
        const channel = current;
        const work = settle(channel, message)
          .catch((err) => {
            this.logger.error({ err }, 'could not settle a message, it will come again');
            giveBack(channel, message);
          })
          .finally(() => this.inWork.delete(work));
        this.inWork.add(work);
      },
      { prefetch: options.prefetch ?? 10 },
    );
    await consumer.waitForConnect();
  }

  private async handle(
    message: ConsumeMessage,
    handlers: EventHandlers,
  ): Promise<{ type: 'done' } | { type: 'retry' | 'dead'; error: unknown }> {
    try {
      const event = decodeEnvelope(message.content);
      const handler = handlers[event.type] as ((e: EventEnvelope) => Promise<void>) | undefined;
      if (!handler) throw notForThisVersion(event.type);
      await runInContext({ requestId: event.traceId ?? event.id }, () => handler(event));
      eventsConsumed.inc({ type: event.type, outcome: 'ok' });
      eventHandled.publish({ service: this.service, id: event.id } satisfies EventHandled);
      return { type: 'done' };
    } catch (error) {
      return { type: error instanceof PermanentError ? 'dead' : 'retry', error };
    }
  }

  /** Takes no more messages and waits for the ones in work. What they use must still be open. */
  async stopConsuming(): Promise<void> {
    const stops = this.consumers.map((consumer) => consumer.cancelAll());
    // It fails only if the connection is gone, and then nothing arrives either.
    await Promise.allSettled(stops);
    await Promise.all(this.inWork);
  }

  async close(): Promise<void> {
    await this.stopConsuming();
    await this.connection.close();
  }
}

/** Resolves when the other queue has the message on disk. */
const moveTo = (
  channel: ConfirmChannel,
  queue: string,
  { content, properties }: ConsumeMessage,
  headers: Record<string, unknown>,
) =>
  new Promise<void>((resolve, reject) => {
    const { contentType, messageId, type } = properties;
    channel.sendToQueue(
      queue,
      content,
      { contentType, messageId, type, persistent: true, headers },
      (error) => (error ? reject(error) : resolve()),
    );
  });

/** A closed channel throws, and has already given back everything it had. */
function giveBack(channel: ConfirmChannel, message: ConsumeMessage): void {
  try {
    channel.nack(message, false, true);
  } catch {}
}
