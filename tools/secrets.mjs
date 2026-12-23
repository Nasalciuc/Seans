#!/usr/bin/env node
// Creates .secrets/ for docker compose and for local development. Existing files are kept,
// so running it again after a new secret is introduced only adds what is missing.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('../.secrets/', import.meta.url));
mkdirSync(folder, { recursive: true, mode: 0o700 });

const created = [];
function secret(name, make) {
  const file = join(folder, name);
  if (existsSync(file)) return;
  // Containers run as another user and must be able to read the file; the folder is closed.
  writeFileSync(file, make(), { mode: 0o644 });
  created.push(name);
}
const random = (bytes = 32) => randomBytes(bytes).toString('base64url');

if (!existsSync(join(folder, 'access_private_key'))) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  secret('access_private_key', () => privateKey.export({ type: 'pkcs8', format: 'pem' }));
  secret('access_public_keys', () => publicKey.export({ type: 'spki', format: 'pem' }));
}
secret('refresh_secrets', () => random(48));
secret('otp_pepper', () => random(48));

secret('postgres_password', () => random());
for (const service of ['auth', 'users', 'notification', 'catalog', 'rating']) {
  const url = (role) => `postgres://${service}_${role}:${random()}@postgres:5432/${service}`;
  secret(`${service}_database_url`, () => url('app'));
  secret(`${service}_migrate_database_url`, () => url('owner'));
}

for (const store of ['state', 'cache']) {
  if (existsSync(join(folder, `redis_${store}_url`))) continue;
  const password = random();
  secret(`redis_${store}_url`, () => `redis://:${password}@redis-${store}:6379`);
  secret(`redis_${store}.conf`, () => `requirepass ${password}\n`);
}

if (!existsSync(join(folder, 'rabbitmq_url'))) {
  const password = random();
  secret('rabbitmq_url', () => `amqp://seans:${password}@rabbitmq:5672`);
  secret('rabbitmq.conf', () => `default_user = seans\ndefault_pass = ${password}\n`);
}

// Mailpit keeps every email on this machine. For real ones, write your provider's address:
// smtps://user:password@smtp.example.com
secret('smtp_url', () => 'smtp://mailpit:1025');

// Optional: paste the "API Read Access Token" from themoviedb.org to import real films.
secret('tmdb_token', () => '');

console.log(created.length > 0 ? `Created: ${created.join(', ')}` : 'Nothing to create.');
