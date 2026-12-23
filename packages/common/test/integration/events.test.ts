import { type Channel, connect } from 'amqplib';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus, type EventEnvelope, PermanentError } from '../../src/events.js';
import { eventually, testLogger, testUrls, uniqueName } from '../../src/testing.js';

const data = { filmId: 'f-1', votes: 3, average: 7.5, weighted: 6.9 };

describe('EventBus', () => {
  const open: EventBus[] = [];
  const queues: string[] = [];

  const bus = (service: string, delays = [20, 20]) => {
    const created = new EventBus(testUrls.rabbitmq, service, testLogger, delays);
    open.push(created);
    queues.push(service);
    return created;
  };

  const inspect = async <T>(work: (channel: Channel) => Promise<T>) => {
    const connection = await connect(testUrls.rabbitmq);
    try {
      return await work(await connection.createChannel());
    } finally {
      await connection.close();
    }
  };

  afterEach(async () => {
    await Promise.all(open.splice(0).map((b) => b.close()));
    await inspect(async (channel) => {
      for (const queue of queues.splice(0)) {
        for (const name of [queue, `${queue}.dlq`, `${queue}.retry.1`, `${queue}.retry.2`]) {
          await channel.deleteQueue(name);
        }
      }
    });
  });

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
      inspect(async (channel) => {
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
    await eventually(() =>
      inspect(async (channel) => {
        const { messageCount } = await channel.checkQueue(`${service}.dlq`);
        expect(messageCount).toBe(1);
      }),
    );
    expect(attempts).toBe(1);
  });

  it('reports a failure instead of queueing when the broker is away', async () => {
    const lonely = new EventBus('amqp://127.0.0.1:1', uniqueName('lonely'), testLogger);
    await expect(lonely.publish('rating.film.updated', data)).rejects.toThrow();
    await lonely.close();
  });
});
