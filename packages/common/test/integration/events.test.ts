import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, type EventEnvelope, PermanentError } from '../../src/events.js';
import { createTestBroker, eventually, testLogger, withBroker } from '../../src/testing.js';

const data = { filmId: 'f-1', votes: 3, average: 7.5, weighted: 6.9, version: 1 };

describe('EventBus', () => {
  let broker: Awaited<ReturnType<typeof createTestBroker>>;
  const open: EventBus[] = [];

  const bus = (service: string) => {
    const created = new EventBus(broker.url, service, testLogger, { retryDelaysMs: [20, 20] });
    open.push(created);
    return created;
  };

  beforeEach(async () => {
    broker = await createTestBroker();
  });
  afterEach(async () => {
    await Promise.all(open.splice(0).map((b) => b.close()));
    await broker.drop();
  });

  const waiting = (queue: string) =>
    withBroker(broker.url, async (channel) => (await channel.checkQueue(queue)).messageCount);

  it('delivers to every service, once per service', async () => {
    const received: string[] = [];
    const listen = (name: string) => async (event: EventEnvelope<'rating.film.updated'>) => {
      if (event.data.filmId === data.filmId) received.push(name);
    };
    await bus('one').subscribe({ 'rating.film.updated': listen('one') });
    await bus('one').subscribe({ 'rating.film.updated': listen('one') });
    await bus('two').subscribe({ 'rating.film.updated': listen('two') });

    await bus('sender').publish('rating.film.updated', data);

    await eventually(async () => expect(received.toSorted()).toEqual(['one', 'two']));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(2);
  });

  it('retries with a pause, then succeeds', async () => {
    let attempts = 0;
    await bus('flaky').subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('not yet');
      },
    });
    await bus('sender').publish('rating.film.updated', data);
    await eventually(async () => expect(attempts).toBe(3));
  });

  it('parks a message that keeps failing in the dead-letter queue', async () => {
    const service = 'broken';
    let attempts = 0;
    await bus(service).subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        throw new Error('always');
      },
    });
    await bus('sender').publish('rating.film.updated', data, { id: 'evt-1' });

    const dead = await eventually(() =>
      withBroker(broker.url, async (channel) => {
        const message = await channel.get(`${service}.dlq`, { noAck: true });
        if (!message) throw new Error('nothing in the dead-letter queue yet');
        return message;
      }),
    );
    expect(attempts).toBe(3);
    expect(dead.properties.messageId).toBe('evt-1');
    expect(dead.properties.headers?.['x-error']).toBe('always');
  });

  it('does not retry what can never work', async () => {
    const service = 'picky';
    let attempts = 0;
    await bus(service).subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        throw new PermanentError('no such film');
      },
    });
    await bus('sender').publish('rating.film.updated', data);
    await eventually(async () => expect(await waiting(`${service}.dlq`)).toBe(1));
    expect(attempts).toBe(1);
  });

  it('does not call an event sent when no queue takes it', async () => {
    const sender = bus('sender');
    await expect(sender.publish('rating.film.updated', data)).rejects.toThrow('no queue');

    const received: string[] = [];
    await bus('late').subscribe({
      'rating.film.updated': async (event) => void received.push(event.id),
    });
    await sender.publish('rating.film.updated', data, { id: 'evt-2' });
    await eventually(async () => expect(received).toEqual(['evt-2']));
  });

  it('finishes the event in work before it stops', async () => {
    const service = 'slow';
    const consumer = bus(service);
    let started = false;
    let finished = false;
    await consumer.subscribe({
      'rating.film.updated': async () => {
        started = true;
        await new Promise((resolve) => setTimeout(resolve, 200));
        finished = true;
      },
    });
    await bus('sender').publish('rating.film.updated', data);
    await eventually(async () => expect(started).toBe(true));
    await consumer.stopConsuming();
    expect(finished).toBe(true);
    await consumer.close();
    expect(await waiting(service)).toBe(0);
  });

  it('keeps working when the connection is lost under a handler', async () => {
    const service = 'cut';
    const consumer = bus(service);
    const started: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await consumer.subscribe({
      'rating.film.updated': async ({ id }) => {
        started.push(id);
        if (started.length === 1) await held;
      },
    });
    const sender = bus('sender');
    await sender.publish('rating.film.updated', data, { id: 'evt-3' });
    await eventually(async () => expect(started).toHaveLength(1));

    const { connection } = consumer as unknown as { connection: AmqpConnectionManager };
    connection.reconnect();
    // The new connection gets the event again. Then the old handler finishes too: if its answer
    // went to the new one, the broker would find it wrong and hang up.
    await eventually(async () => expect(started).toEqual(['evt-3', 'evt-3']));
    const cutAgain = vi.fn();
    connection.on('disconnect', cutAgain);
    release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(cutAgain).not.toHaveBeenCalled();

    await sender.publish('rating.film.updated', data, { id: 'evt-4' });
    await eventually(async () => expect(started).toEqual(['evt-3', 'evt-3', 'evt-4']));
    await consumer.close();
    expect(await waiting(service)).toBe(0);
  });

  it('reports a failure instead of queueing when the broker is away', async () => {
    const lonely = new EventBus('amqp://127.0.0.1:1', 'lonely', testLogger);
    await expect(lonely.publish('rating.film.updated', data)).rejects.toThrow();
    await lonely.close();
  });
});
