#!/usr/bin/env node
// Creates .secrets/ for docker compose and for local development. Existing files are kept,
// so running it again after a new secret is introduced only adds what is missing.
import { createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = process.argv[2] ?? fileURLToPath(new URL('../.secrets/', import.meta.url));
mkdirSync(folder, { recursive: true });
// Also when it was there before. The files inside can be read by anyone who gets this far.
chmodSync(folder, 0o700);

const pathOf = (name) => join(folder, name);
const random = (bytes = 32) => randomBytes(bytes).toString('base64url');

const created = [];
function secret(name, make) {
  if (!existsSync(pathOf(name))) {
    // Under another name first: a run that is cut short must not leave half a file behind.
    const draft = `${pathOf(name)}.${process.pid}`;
    writeFileSync(draft, make());
    try {
      // Unlike a rename, it replaces nothing. If another run was faster, its secret stays.
      linkSync(draft, pathOf(name));
      created.push(name);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    } finally {
      rmSync(draft);
    }
  }
  // Containers run as another user and must be able to read it; the folder is closed. Said each
  // time, because a strict umask takes it back, here and in files that were put here by hand.
  if (!lstatSync(pathOf(name)).isSymbolicLink()) return chmodSync(pathOf(name), 0o644);
  // What is behind a link stands in another folder, which others may be able to open.
  console.warn(`${name} is a link. The containers can read that file only if everyone can.`);
}

/** The same secret in two files. The second is made from the first, now or in a later run. */
function pair([first, make], [second, derive]) {
  // In this order, or a run that makes both at this moment would look like a lost file.
  if (existsSync(pathOf(second)) && !existsSync(pathOf(first))) {
    console.error(
      `${second} is here, but ${first} is not. They hold the same secret, and a new ${first} ` +
        `would not fit. Put the old one back. Or delete ${second} as well, together with the ` +
        'data: the volumes of the databases know only the old secret.',
    );
    process.exit(1);
  }
  secret(first, make);
  secret(second, () => derive(readFileSync(pathOf(first), 'utf8').trim()));
}
const passwordIn = (url) => decodeURIComponent(new URL(url).password);

pair(
  [
    'access_private_key',
    () => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ],
  ['access_public_keys', (pem) => createPublicKey(pem).export({ type: 'spki', format: 'pem' })],
);
secret('refresh_secrets', () => random(48));
secret('otp_pepper', () => random(48));

secret('postgres_password', () => random());
for (const service of ['auth', 'users', 'notification', 'catalog', 'rating']) {
  const url = (role) => `postgres://${service}_${role}:${random()}@postgres:5432/${service}`;
  secret(`${service}_database_url`, () => url('app'));
  secret(`${service}_migrate_database_url`, () => url('owner'));
}

for (const store of ['state', 'cache']) {
  pair(
    [`redis_${store}_url`, () => `redis://:${random()}@redis-${store}:6379`],
    [`redis_${store}.conf`, (url) => `requirepass ${passwordIn(url)}\n`],
  );
}
pair(
  ['rabbitmq_url', () => `amqp://seans:${random()}@rabbitmq:5672`],
  ['rabbitmq.conf', (url) => `default_user = seans\ndefault_pass = ${passwordIn(url)}\n`],
);

// Mailpit keeps every email on this machine. For real ones, write your provider's address:
// smtps://user:password@smtp.example.com
secret('smtp_url', () => 'smtp://mailpit:1025');

// Optional: paste the "API Read Access Token" from themoviedb.org to import real films.
secret('tmdb_token', () => '');

console.log(created.length > 0 ? `Created: ${created.join(', ')}` : 'Nothing to create.');
