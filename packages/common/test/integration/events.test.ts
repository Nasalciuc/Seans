import type { AmqpConnectionManager } from 'amqp-connection-manager';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, type EventEnvelope, PermanentError } from '../../src/events.js';
import { createTestBroker, eventually, testLogger, withBroker } from '../../src/testing.js';

const data = { filmId: 'f-1', votes: 3, average: 7.5, weighted: 6.9, version: 1 };

describe('EventBus', () => {
  let opened: AsyncDisposableStack;
  let broker: Awaited<ReturnType<typeof createTestBroker>>;

  const bus = (service: string, url = broker.url) => {
    const created = new EventBus(url, service, testLogger, { retryDelaysMs: [20, 20] });
    opened.defer(() => created.close());
    return created;
  };

  beforeEach(async () => {
    opened = new AsyncDisposableStack();
    broker = await createTestBroker();
    opened.defer(broker.drop);
  });
  afterEach(() => opened.disposeAsync());

  const waiting = (queue: string) =>
    withBroker(broker.url, async (channel) => (await channel.checkQueue(queue)).messageCount);

  /** The next message of a queue, as soon as there is one. */
  const take = (queue: string) =>
    eventually(() =>
      withBroker(broker.url, async (channel) => {
        const message = await channel.get(queue, { noAck: true });
        if (!message) throw new Error(`nothing in ${queue} yet`);
        return message;
      }),
    );

  it('delivers to every service, once per service', async () => {
    const received: string[] = [];
    const listen = (name: string) => async (event: EventEnvelope<'rating.film.updated'>) => {
      received.push(`${name}: ${event.data.votes}`);
    };
    await bus('one').subscribe({ 'rating.film.updated': listen('one') });
    await bus('one').subscribe({ 'rating.film.updated': listen('one') });
    await bus('two').subscribe({ 'rating.film.updated': listen('two') });

    const sender = bus('sender');
    await sender.publish('rating.film.updated', data);
    // The queues keep the order: a second copy of the first event would come before this one.
    await sender.publish('rating.film.updated', { ...data, votes: 4 });
    await eventually(async () =>
      expect(received.toSorted()).toEqual(['one: 3', 'one: 4', 'two: 3', 'two: 4']),
    );
  });

  it('retries with a pause, then succeeds', async () => {
    let attempts = 0;
    await bus('flaky').subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        // Such an answer, of somebody else, says nothing about the event.
        if (attempts === 1) JSON.parse('<h1>502 Bad Gateway</h1>');
        if (attempts === 2) throw new Error('not yet');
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

    const dead = await take(`${service}.dlq`);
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
    const firstAttempt = { headers: { 'x-attempt': 1 } };
    await bus('sender').publish('rating.film.updated', data);
    expect((await take(`${service}.dlq`)).properties).toMatchObject(firstAttempt);
    expect(attempts).toBe(1);

    const updated = (data: unknown) =>
      JSON.stringify({ id: 'evt-6', type: 'rating.film.updated', data });
    // The last one has a film nobody can write down.
    const unreadable = updated({ filmId: { toString: null } });
    for (const nonsense of ['not an event', 'null', '{}', updated(null), unreadable]) {
      await withBroker(broker.url, async (channel) => {
        channel.sendToQueue(service, Buffer.from(nonsense));
        await channel.close();
      });
      const { content, properties } = await take(`${service}.dlq`);
      expect(String(content)).toBe(nonsense);
      expect(properties).toMatchObject(firstAttempt);
    }
    expect(attempts).toBe(1);
  });

  it('tries again with an event that only the next version of the service may know', async () => {
    const service = 'older';
    await bus(service).subscribe({ 'rating.film.updated': async () => {} });
    for (const type of ['catalog.film.published', 'catalog.film.renamed']) {
      const event = Buffer.from(JSON.stringify({ id: 'evt-5', type, data: {} }));
      await withBroker(broker.url, async (channel) => {
        channel.sendToQueue(service, event);
        await channel.close();
      });
      const { properties } = await take(`${service}.dlq`);
      expect(properties).toMatchObject({ headers: { 'x-attempt': 3 } });
    }
  });

  it('does not lose an event when the queue it should wait in is gone', async () => {
    const service = 'robbed';
    let attempts = 0;
    await bus(service).subscribe({
      'rating.film.updated': async () => {
        attempts += 1;
        throw new Error('always');
      },
    });
    await withBroker(broker.url, async (channel) => {
      for (const name of ['retry.1', 'dlq']) await channel.deleteQueue(`${service}.${name}`);
    });
    await bus('sender').publish('rating.film.updated', data);
    await eventually(async () => expect(attempts).toBe(3));
    await eventually(async () => expect(await waiting(`${service}.dlq`)).toBe(1));
  });

  it('does not call an event sent when no queue takes it', async () => {
    const sender = bus('sender');
    // Twice at the same moment, as the outbox can do: each of them has to hear of it.
    const copies = [1, 2].map(() => sender.publish('rating.film.updated', data, { id: 'evt-0' }));
    for (const copy of copies) await expect(copy).rejects.toThrow('no queue');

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
    const work = Promise.withResolvers<void>();
    opened.defer(() => work.resolve());
    const started = vi.fn();
    await consumer.subscribe({
      'rating.film.updated': () => {
        started();
        return work.promise;
      },
    });
    await bus('sender').publish('rating.film.updated', data);
    await eventually(async () => expect(started).toHaveBeenCalled());

    const stopped = vi.fn();
    const stopping = consumer.stopConsuming().then(stopped);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stopped).not.toHaveBeenCalled();
    work.resolve();
    await stopping;
    await consumer.close();
    expect(await waiting(service)).toBe(0);
  });

  it('keeps working when the connection is lost under a handler', async () => {
    const service = 'cut';
    const consumer = bus(service);
    const started: string[] = [];
    const work = Promise.withResolvers<void>();
    opened.defer(() => work.resolve());
    await consumer.subscribe({
      'rating.film.updated': async ({ id }) => {
        started.push(id);
        if (started.length === 1) await work.promise;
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
    work.resolve();

    // Sent after that answer, so by the time it is here the broker has had its say.
    await sender.publish('rating.film.updated', data, { id: 'evt-4' });
    await eventually(async () => expect(started).toEqual(['evt-3', 'evt-3', 'evt-4']));
    expect(cutAgain).not.toHaveBeenCalled();
    await consumer.close();
    expect(await waiting(service)).toBe(0);
  });

  it('reports a failure instead of queueing when the broker is away', async () => {
    const lonely = bus('lonely', 'amqp://127.0.0.1:1');
    await expect(lonely.publish('rating.film.updated', data)).rejects.toThrow();
  });
});
