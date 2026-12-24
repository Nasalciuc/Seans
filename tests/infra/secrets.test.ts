import { spawn, spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../tools/secrets.mjs', import.meta.url));

describe('pnpm secrets', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'secrets-'));
  });

  const run = (umask = '022') =>
    spawnSync('sh', ['-c', `umask ${umask}; exec "$@"`, 'sh', process.execPath, script, folder], {
      encoding: 'utf8',
    });
  const read = (name: string) => readFileSync(join(folder, name), 'utf8');
  const everything = () => readdirSync(folder).map((name) => [name, read(name)]);

  it('closes the folder to everyone else, even one that was open', () => {
    chmodSync(folder, 0o755);
    run();
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it('lets the containers read every file, also with a strict umask', () => {
    const closed = () =>
      readdirSync(folder).filter((name) => (statSync(join(folder, name)).mode & 0o777) !== 0o644);
    expect(run('077').status).toBe(0);
    expect(closed()).toEqual([]);
    // One that somebody has written by hand.
    chmodSync(join(folder, 'tmdb_token'), 0o600);
    run('077');
    expect(closed()).toEqual([]);
  });

  it('leaves alone what is behind a link', () => {
    const elsewhere = join(mkdtempSync(join(tmpdir(), 'elsewhere-')), 'token');
    writeFileSync(elsewhere, 'mine', { mode: 0o600 });
    symlinkSync(elsewhere, join(folder, 'tmdb_token'));
    const { status, stderr } = run();
    expect(status).toBe(0);
    expect(stderr).toContain('tmdb_token is a link');
    expect(statSync(elsewhere).mode & 0o777).toBe(0o600);
    expect(read('tmdb_token')).toBe('mine');
  });

  it('makes what is missing and never touches what is there', () => {
    expect(run().status).toBe(0);
    const before = everything();
    expect(before.length).toBeGreaterThan(20);
    expect(run().stdout).toContain('Nothing to create.');
    expect(everything()).toEqual(before);
  });

  it.each([
    ['access_private_key', 'access_public_keys'],
    ['redis_state_url', 'redis_state.conf'],
    ['redis_cache_url', 'redis_cache.conf'],
    ['rabbitmq_url', 'rabbitmq.conf'],
  ])('makes the second file of a pair from %s, or refuses to guess', (first, second) => {
    run();
    const before = everything();
    rmSync(join(folder, second));
    expect(run().stdout).toContain(second);
    expect(everything()).toEqual(before);

    rmSync(join(folder, first));
    const refused = run();
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(first);
    expect(readdirSync(folder)).not.toContain(first);
  });

  const expectPairsToFit = () => {
    const spki = { type: 'spki', format: 'pem' } as const;
    const fromPrivate = createPublicKey(createPrivateKey(read('access_private_key')));
    expect(read('access_public_keys')).toBe(fromPrivate.export(spki));
    for (const [url, conf] of [
      ['redis_state_url', 'redis_state.conf'],
      ['redis_cache_url', 'redis_cache.conf'],
      ['rabbitmq_url', 'rabbitmq.conf'],
    ] as const) {
      const { password } = new URL(read(url));
      expect(password.length).toBeGreaterThan(30);
      expect(read(conf)).toContain(password);
    }
  };

  it('writes the same secret in both files of a pair', () => {
    run();
    expectPairsToFit();
  });

  it('does that also when it is started several times at once', async () => {
    const runs = Array.from({ length: 6 }, () =>
      once(spawn(process.execPath, [script, folder]), 'close'),
    );
    const statuses = (await Promise.all(runs)).map(([status]) => status);
    expect(statuses).toEqual(Array(6).fill(0));
    expectPairsToFit();
    const drafts = readdirSync(folder).filter((name) => /\d$/.test(name));
    expect(drafts).toEqual([]);
  });
});
