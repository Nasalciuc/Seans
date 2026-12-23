import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus, type EventEnvelope, PermanentError } from '../../src/events.js';
import {
  deleteQueues,
  eventually,
  testLogger,
  testUrls,
  uniqueName,
  withBroker,
} from '../../src/testing.js';

const data = { filmId: 'f-1', votes: 3, average: 7.5, weighted: 6.9 };

/** Events of these tests only: other tests use the same broker. */
const exchange = uniqueName('events');

describe('EventBus', () => {
  const open: EventBus[] = [];
  const services: string[] = [];

  const bus = (service: string) => {
    const options = { exchange, retryDelaysMs: [20, 20] };
    const created = new EventBus(testUrls.rabbitmq, service, testLogger, options);
    open.push(created);
    services.push(service);
    return created;
  };

  afterEach(async () => {
    await Promise.all(open.splice(0).map((b) => b.close()));
    for (const service of services.splice(0)) await deleteQueues(service);
  });
  afterAll(() => withBroker((channel) => channel.deleteExchange(exchange)));

  const waiting = (queue: string) =>
    withBroker(async (channel) => (await channel.checkQueue(queue)).messageCount);

  it('delivers to every service, once per service', async () => {
    const one = uniqueName('one');
    const two = uniqueName('two');
    const received: string[] = [];
    const listen = (name: string) => async (event: EventEnvelope<'rating.film.updated'>) => {
      if (event.data.filmId === data.filmId) received.push(name);
    };
    await bus(one).subscribe({ 'rating.film.updated': listen(one) });
    await bus(one).subscribe({ 'rating.film.updated': listen(one) });
    await bus(two).subscribe({ 'rating.film.updated': listen(two) });

    await bus(uniqueName('sender')).publish('rating.film.updated', data);

    await eventually(async () => expect(received.toSorted()).toEqual([one, two].toSorted()));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(2);
  });

  it('retries with a pause, then succeeds', async () => {
    const service = uniqueName('flaky');
    let attempts = 0;
    await bus(service).subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('not yet');
      },
    });
    await bus(uniqueName('sender')).publish('rating.film.updated', data);
    await eventually(async () => expect(attempts).toBe(3));
  });

  it('parks a message that keeps failing in the dead-letter queue', async () => {
    const service = uniqueName('broken');
    let attempts = 0;
    await bus(service).subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        throw new Error('always');
      },
    });
    await bus(uniqueName('sender')).publish('rating.film.updated', data, { id: 'evt-1' });

    const dead = await eventually(() =>
      withBroker(async (channel) => {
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
    const service = uniqueName('picky');
    let attempts = 0;
    await bus(service).subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        throw new PermanentError('no such film');
      },
    });
    await bus(uniqueName('sender')).publish('rating.film.updated', data);
    await eventually(async () => expect(await waiting(`${service}.dlq`)).toBe(1));
    expect(attempts).toBe(1);
  });

  it('does not call an event sent when no queue takes it', async () => {
    const sender = bus(uniqueName('sender'));
    await expect(sender.publish('rating.film.updated', data)).rejects.toThrow('no queue');

    const received: string[] = [];
    await bus(uniqueName('late')).subscribe({
      'rating.film.updated': async (event) => void received.push(event.id),
    });
    await sender.publish('rating.film.updated', data, { id: 'evt-2' });
    await eventually(async () => expect(received).toEqual(['evt-2']));
  });

  it('finishes the event in work before it stops', async () => {
    const service = uniqueName('slow');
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
    await bus(uniqueName('sender')).publish('rating.film.updated', data);
    await eventually(async () => expect(started).toBe(true));
    await consumer.stopConsuming();
    expect(finished).toBe(true);
    await consumer.close();
    expect(await waiting(service)).toBe(0);
  });

  it('keeps working when the connection is lost under a handler', async () => {
    const service = uniqueName('cut');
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
    const sender = bus(uniqueName('sender'));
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
    const lonely = new EventBus('amqp://127.0.0.1:1', uniqueName('lonely'), testLogger);
    await expect(lonely.publish('rating.film.updated', data)).rejects.toThrow();
    await lonely.close();
  });
});
