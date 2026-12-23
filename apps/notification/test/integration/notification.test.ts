import { once } from 'node:events';
import { type AddressInfo, connect, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { INestApplicationContext } from '@nestjs/common';
import { EventBus } from '@seans/common/events';
import { createService } from '@seans/common/service';
import {
  countHandled,
  createTestBroker,
  createTestDatabase,
  eventually,
  testLogger,
  testUrls,
  uniqueName,
} from '@seans/common/testing';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { type Config, readConfig } from '../../src/config.js';
import { Mailer } from '../../src/mailer.js';
import { serviceOptions } from '../../src/notification.module.js';

interface Message {
  MessageID: string;
  Subject: string;
  To: { Address: string }[];
}

const inboxOf = async (email: string): Promise<Message[]> => {
  const query = encodeURIComponent(`to:"${email}"`);
  const response = await fetch(`${testUrls.mailpit}/api/v1/search?query=${query}`);
  return ((await response.json()) as { messages: Message[] }).messages;
};

/** The road to the real mail server, with accidents when a test wants them. */
const road = { hangUps: 0, delayMs: 0 };
const smtp = createServer((socket) => {
  socket.on('error', () => {});
  if (road.hangUps > 0) {
    road.hangUps -= 1;
    setTimeout(() => socket.destroy(), road.delayMs);
    return;
  }
  const real = new URL(process.env.TEST_SMTP_URL ?? 'smtp://127.0.0.1:1025');
  const server = connect(Number(real.port), real.hostname).on('error', () => socket.destroy());
  setTimeout(() => socket.pipe(server).pipe(socket), road.delayMs);
});

describe('notification', () => {
  /** Closed at the end, the last first, also when only a part of it could be opened. */
  const opened = new AsyncDisposableStack();
  afterAll(() => opened.disposeAsync());
  let broker: Awaited<ReturnType<typeof createTestBroker>>;
  let sender: EventBus;
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Client;
  let app: INestApplicationContext;

  const start = async () => {
    const config = readConfig({
      DATABASE_URL: database.url,
      RABBITMQ_URL: broker.url,
      SMTP_URL: `smtp://127.0.0.1:${(smtp.address() as AddressInfo).port}`,
      MAIL_FROM: 'Seans <no-reply@seans.test>',
    });
    app = await createService(serviceOptions(config, testLogger));
  };

  beforeAll(async () => {
    broker = await createTestBroker();
    opened.defer(broker.drop);
    sender = new EventBus(broker.url, 'sender', testLogger);
    opened.defer(() => sender.close());
    database = await createTestDatabase(fileURLToPath(new URL('../../drizzle', import.meta.url)));
    opened.defer(database.drop);
    db = new Client({ connectionString: database.url });
    opened.defer(() => db.end());
    await db.connect();
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    opened.defer(() => void smtp.close());
    await start();
    // One of the tests stops it and starts another.
    opened.defer(() => app.close());
  });

  const newEmail = () => `${uniqueName('ana')}@seans.test`;
  const request = (email: string, locale: string, expiresInMs = 60_000) => ({
    email,
    code: '048215',
    locale,
    expiresAt: new Date(Date.now() + expiresInMs),
  });

  const finished = (outcome: 'ok' | 'retried') => countHandled('auth.otp.requested', outcome);
  /** Sends the same event a number of times, and waits until the service is done with all of them. */
  const deliver = async (data: ReturnType<typeof request>, times = 1, id = crypto.randomUUID()) => {
    const before = await finished('ok');
    const copies = Array.from({ length: times }, () =>
      sender.publish('auth.otp.requested', data, { id }),
    );
    await Promise.all(copies);
    await eventually(async () => expect(await finished('ok')).toBe(before + times));
    return id;
  };

  it.each([
    ['ro', '048215 e codul tău pentru Seans'],
    ['ru', '048215 — ваш код для Seans'],
  ])('sends the code in %s', async (locale, subject) => {
    const email = newEmail();
    await deliver(request(email, locale));
    expect(await inboxOf(email)).toMatchObject([{ Subject: subject }]);
  });

  it('sends one email for an event delivered twice, one after another or at once', async () => {
    const email = newEmail();
    const id = await deliver(request(email, 'ro'), 5);
    expect(await inboxOf(email)).toMatchObject([{ MessageID: `${id}@seans` }]);
    await deliver(request(email, 'ro'), 1, id);
    expect(await inboxOf(email)).toHaveLength(1);
  });

  it('leaves an email to the instance that is sending it, for a while', async () => {
    const email = newEmail();
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO deliveries (event_id, channel, template, claimed_until)
       VALUES ($1, 'email', 'otp', now() + interval '1 minute')`,
      [id],
    );
    const retried = await finished('retried');
    const delivered = deliver(request(email, 'ro'), 1, id);
    await eventually(async () => expect(await finished('retried')).toBe(retried + 1));
    expect(await inboxOf(email)).toHaveLength(0);
    // Its time is over and it never came back, so we send it.
    await db.query('UPDATE deliveries SET claimed_until = now() WHERE event_id = $1', [id]);
    await delivered;
    expect(await inboxOf(email)).toHaveLength(1);
  });

  it('tries again soon after the mail server hung up', async () => {
    const email = newEmail();
    road.hangUps = 1;
    await deliver(request(email, 'ro'));
    expect(await inboxOf(email)).toHaveLength(1);
  });

  it('gives back only its own claim when the send fails', async () => {
    const email = newEmail();
    const [ok, retried] = [await finished('ok'), await finished('retried')];
    Object.assign(road, { hangUps: 1, delayMs: 300 });
    const id = crypto.randomUUID();
    await sender.publish('auth.otp.requested', request(email, 'ro'), { id });

    // While it waits for the mail server, its claim runs out and another instance takes over.
    const theirs = await eventually(async () => {
      const { rows } = await db.query(
        `UPDATE deliveries SET claimed_until = now() + interval '900 milliseconds'
         WHERE event_id = $1 RETURNING claimed_until`,
        [id],
      );
      if (rows.length === 0) throw new Error('not claimed yet');
      return rows;
    });
    await eventually(async () => expect(await finished('retried')).toBe(retried + 1));
    road.delayMs = 0;
    const kept = await db.query('SELECT claimed_until FROM deliveries WHERE event_id = $1', [id]);
    expect(kept.rows).toEqual(theirs);

    await eventually(async () => expect(await finished('ok')).toBe(ok + 1), 10_000);
    expect(await inboxOf(email)).toHaveLength(1);
  }, 15_000);

  it.each([
    ['once', 1],
    ['every time', 9],
  ])('does not send again what it has sent, if writing that down fails %s', async (_, times) => {
    await db.query(`
      CREATE SEQUENCE tries;
      CREATE FUNCTION fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF nextval('tries') <= ${times} THEN RAISE 'the connection is lost'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail BEFORE UPDATE OF sent_at ON deliveries
        FOR EACH ROW EXECUTE FUNCTION fail()`);
    onTestFinished(async () => {
      await db.query('DROP FUNCTION fail CASCADE; DROP SEQUENCE tries');
    });
    const email = newEmail();
    const retried = await finished('retried');
    const id = await deliver(request(email, 'ro'));
    expect(await finished('retried')).toBe(retried);
    expect(await inboxOf(email)).toHaveLength(1);
    const { rows } = await db.query('SELECT sent_at FROM deliveries WHERE event_id = $1', [id]);
    expect(rows[0].sent_at !== null).toBe(times === 1);
  });

  it('gives up on a mail server that takes the call and then says nothing', async () => {
    const silent = createServer().listen(0, '127.0.0.1');
    onTestFinished(() => void silent.close());
    await once(silent, 'listening');
    const { port } = silent.address() as AddressInfo;
    const mailer = new Mailer({ SMTP_URL: `smtp://127.0.0.1:${port}` } as Config);
    const mail = { to: newEmail(), subject: 'Cod', text: '048215', html: '048215' };
    await expect(mailer.send('1', mail)).rejects.toThrow('Greeting never received');
  }, 8000);

  it('does not send a code that has already expired', async () => {
    const email = newEmail();
    const id = await deliver(request(email, 'ro', -1000));
    // A second copy has nothing to wait for.
    const retried = await finished('retried');
    await deliver(request(email, 'ro', -1000), 1, id);
    expect(await finished('retried')).toBe(retried);
    expect(await inboxOf(email)).toHaveLength(0);
    const { rows } = await db.query('SELECT sent_at FROM deliveries WHERE event_id = $1', [id]);
    expect(rows).toEqual([{ sent_at: null }]);
  });

  it('finishes the email it is sending before it stops, so nobody gets it again', async () => {
    const email = newEmail();
    road.delayMs = 300;
    const id = crypto.randomUUID();
    await sender.publish('auth.otp.requested', request(email, 'ro'), { id });
    const claimed = () => db.query('SELECT FROM deliveries WHERE event_id = $1', [id]);
    await eventually(async () => expect((await claimed()).rowCount).toBe(1));
    await app.close();
    road.delayMs = 0;
    const { rows } = await db.query('SELECT sent_at FROM deliveries WHERE event_id = $1', [id]);
    expect(rows[0].sent_at).not.toBeNull();

    await start();
    await deliver(request(email, 'ro'), 1, id);
    expect(await inboxOf(email)).toHaveLength(1);
  });
});
