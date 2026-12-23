import type { INestApplicationContext } from '@nestjs/common';
import { EventBus } from '@seans/common/events';
import { createService } from '@seans/common/service';
import {
  createTestDatabase,
  eventually,
  testLogger,
  testUrls,
  uniqueName,
} from '@seans/common/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readConfig } from '../../src/config.js';
import { serviceOptions } from '../../src/notification.module.js';

interface Message {
  Subject: string;
  To: { Address: string }[];
}

const inboxOf = async (email: string): Promise<Message[]> => {
  const query = encodeURIComponent(`to:"${email}"`);
  const response = await fetch(`${testUrls.mailpit}/api/v1/search?query=${query}`);
  return ((await response.json()) as { messages: Message[] }).messages;
};

describe('notification', () => {
  const sender = new EventBus(testUrls.rabbitmq, uniqueName('sender'), testLogger);
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: INestApplicationContext;

  beforeAll(async () => {
    database = await createTestDatabase(new URL('../../drizzle', import.meta.url).pathname);
    const config = readConfig({
      DATABASE_URL: database.url,
      RABBITMQ_URL: testUrls.rabbitmq,
      SMTP_URL: process.env.TEST_SMTP_URL ?? 'smtp://127.0.0.1:1025',
      MAIL_FROM: 'Seans <no-reply@seans.test>',
    });
    app = await createService(serviceOptions(config, testLogger));
  });
  afterAll(async () => {
    await app?.close();
    await sender.close();
    await database.drop();
  });

  const request = (email: string, locale: string, expiresInMs = 60_000) => ({
    email,
    code: '048215',
    locale,
    expiresAt: new Date(Date.now() + expiresInMs),
  });

  it.each([
    ['ro', '048215 e codul tău pentru Seans'],
    ['ru', '048215 — ваш код для Seans'],
  ])('sends the code in %s', async (locale, subject) => {
    const email = `${uniqueName('ana')}@seans.test`;
    await sender.publish('auth.otp.requested', request(email, locale));
    const [message] = await eventually(async () => {
      const messages = await inboxOf(email);
      expect(messages).toHaveLength(1);
      return messages;
    });
    expect(message?.Subject).toBe(subject);
  });

  it('sends one email for an event delivered twice', async () => {
    const email = `${uniqueName('ana')}@seans.test`;
    const id = crypto.randomUUID();
    await sender.publish('auth.otp.requested', request(email, 'ro'), { id });
    await eventually(async () => expect(await inboxOf(email)).toHaveLength(1));
    await sender.publish('auth.otp.requested', request(email, 'ro'), { id });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await inboxOf(email)).toHaveLength(1);
  });

  it('does not send a code that has already expired', async () => {
    const email = `${uniqueName('ana')}@seans.test`;
    await sender.publish('auth.otp.requested', request(email, 'ro', -1000));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await inboxOf(email)).toHaveLength(0);
  });
});
