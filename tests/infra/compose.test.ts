import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The rules that keep the system closed, checked where they are broken most easily: in a
 * Compose file edited in a hurry. One copied `ports: "5432:5432"` puts a database on the
 * internet, even on a server whose firewall says otherwise.
 */

interface Service {
  image: string;
  user?: string;
  ports?: { host_ip?: string }[];
  networks?: Record<string, unknown>;
  volumes?: { source?: string }[];
  secrets?: { source: string; target: string }[];
  environment?: Record<string, string>;
  read_only?: boolean;
  cap_add?: string[];
  cap_drop?: string[];
  security_opt?: string[];
  mem_limit?: string;
  privileged?: boolean;
  network_mode?: string;
  pid?: string;
}
interface Compose {
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean }>;
  secrets: Record<string, unknown>;
}

const root = new URL('../../', import.meta.url);

/** What Compose makes of these files together: each thing is written in one way, and jobs count. */
function read(...files: string[]): Compose {
  const args = files.flatMap((file) => ['--file', file]);
  args.push('--profile', '*', 'config', '--format', 'json');
  return JSON.parse(execFileSync('docker', ['compose', ...args], { cwd: root, encoding: 'utf8' }));
}

const server = read('compose.yaml');
/** What `pnpm start` runs. */
const demo = read('compose.yaml', 'compose.override.yaml');
const local = read('compose.infra.yaml');

/** The services with a database of their own. */
const OWNERS = ['auth', 'catalog', 'notification', 'rating', 'users'];
/** Who may read each secret. A new one needs a line here, and a reason. */
const READERS: Record<string, string[]> = {
  access_private_key: ['auth'],
  access_public_keys: ['gateway'],
  refresh_secrets: ['auth'],
  otp_pepper: ['auth'],
  redis_state_url: ['auth', 'gateway'],
  'redis_state.conf': ['redis-state'],
  redis_cache_url: ['catalog'],
  'redis_cache.conf': ['redis-cache'],
  rabbitmq_url: ['auth', 'catalog', 'notification', 'rating'],
  'rabbitmq.conf': ['rabbitmq'],
  smtp_url: ['notification'],
  tmdb_token: ['catalog'],
  postgres_password: ['postgres'],
  // Postgres makes the two roles of each service from these addresses, at its first start.
  ...Object.fromEntries(
    OWNERS.flatMap((name) => [
      [`${name}_database_url`, [name, 'postgres'].toSorted()],
      [`${name}_migrate_database_url`, [`${name}-migrate`, 'postgres'].toSorted()],
    ]),
  ),
};

/** Down to the last number. Postgres has only two of them. */
const EXACT_VERSION = /^(postgres:\d+|[\w./-]+:v?\d+\.\d+)\.\d+(-[a-z][\w-]*)?$/;

/** Anyone but root, by name or by number. */
const ORDINARY_USER = /^(?!(root|0+)(:|$))\w/;

const servicesOf = (compose: Compose) => Object.entries(compose.services);
const networksOf = (service?: Service) => Object.keys(service?.networks ?? {});
const isOnlyForThisComputer = (port: { host_ip?: string }) => port.host_ip === '127.0.0.1';

describe.each([
  { where: 'on a server', system: server, guests: { outbound: [], tmdb_token: [] } },
  {
    where: 'in the demo',
    system: demo,
    // The mailbox stands where a mail provider would be. The import calls TMDB by itself.
    guests: { outbound: ['mailpit', 'tmdb'], tmdb_token: ['tmdb'] },
  },
])('$where', ({ system, guests }) => {
  const namesOf = (matches: (service: Service) => boolean) =>
    servicesOf(system)
      .filter(([, service]) => matches(service))
      .map(([name]) => name)
      .toSorted();
  const membersOf = (network: string) => namesOf((s) => networksOf(s).includes(network));

  it('only Traefik can be reached from outside', () => {
    const open = namesOf(({ ports = [] }) => !ports.every(isOnlyForThisComputer));
    expect(open).toEqual(['traefik']);
    expect(system.services.traefik?.ports).toHaveLength(1);
  });

  it('every network is closed, except the way in and the way out', () => {
    const open = Object.entries(system.networks).filter(([, network]) => !network.internal);
    expect(open.map(([name]) => name).toSorted()).toEqual(['outbound', 'public']);
    expect(membersOf('public')).toEqual(['traefik']);
    expect(membersOf('outbound')).toEqual(
      ['catalog', 'notification', ...guests.outbound].toSorted(),
    );
  });

  it('the databases are seen only by the services that own them', () => {
    const stores = ['postgres', 'rabbitmq', 'redis-cache'];
    for (const name of stores) expect(networksOf(system.services[name]), name).toEqual(['data']);
    const migrations = OWNERS.map((name) => `${name}-migrate`);
    expect(membersOf('data')).toEqual([...OWNERS, ...migrations, ...stores].toSorted());
  });

  it('the site sees only Traefik and the public API', () => {
    expect(networksOf(system.services.web)).toEqual(['site']);
    expect(membersOf('site')).toEqual(['gateway', 'traefik', 'web']);
  });

  it('each secret is read only by whoever needs it', () => {
    const readers = Object.keys(system.secrets).map((secret) => [
      secret,
      namesOf(({ secrets = [] }) => secrets.some(({ source }) => source === secret)),
    ]);
    const token = { tmdb_token: ['catalog', ...guests.tmdb_token] };
    expect(Object.fromEntries(readers)).toEqual({ ...READERS, ...token });
  });

  it.each(servicesOf(system))('%s runs with as little power as possible', (_name, service) => {
    expect(service.read_only).toBe(true);
    expect(service.cap_drop).toEqual(['ALL']);
    expect(service.cap_add).toBeUndefined();
    expect(service.security_opt).toContain('no-new-privileges:true');
    expect(service.mem_limit).toBeDefined();
    expect(service.privileged ?? service.network_mode ?? service.pid).toBeUndefined();
    // Whoever holds it is root on the machine.
    expect(service.volumes?.map(({ source }) => source).join() ?? '').not.toContain('docker.sock');
    // Our own images say who they run as in the recipe, which is checked below.
    const isOurs = service.image.startsWith('seans/');
    if (service.user !== undefined || !isOurs) expect(service.user).toMatch(ORDINARY_USER);
  });

  it.each(servicesOf(system))('%s gets its secrets as files', (_name, service) => {
    const files = (service.secrets ?? []).map(({ target }) =>
      posix.resolve('/run/secrets', target),
    );
    expect(new Set(files).size, 'two secrets in the same place').toBe(files.length);
    // The value itself would be used even if the file is there as well.
    const secrets = Object.keys(READERS).map((secret) => secret.toUpperCase());
    for (const [variable, value] of Object.entries(service.environment ?? {})) {
      expect(secrets, `${variable} belongs in a file`).not.toContain(variable);
      expect(value, `${variable} holds a password`).not.toMatch(/:\/\/[^/]*:[^/]*@/);
      if (variable.endsWith('_FILE')) expect(files).toContain(value);
    }
  });
});

describe('the edge', () => {
  it('sends the site no cookies: the refresh token would be among them', () => {
    const routes = readFileSync(new URL('infra/traefik/routes.yaml', root), 'utf8');
    const [, site] = /^ {4}web:\n((?: {6}.*\n)+)/m.exec(routes) ?? [];
    expect(site).toContain('      middlewares: [without-cookies, compress]\n');
    expect(routes).toContain(
      '    without-cookies:\n      headers: { customRequestHeaders: { Cookie: "" } }\n',
    );
  });
});

describe('the databases for tests', () => {
  it.each(servicesOf(local))('%s cannot be reached from the network', (_name, { ports = [] }) => {
    expect(ports.filter((port) => !isOnlyForThisComputer(port))).toEqual([]);
  });
});

describe('images', () => {
  it('of ours run as an ordinary user', () => {
    const recipe = readFileSync(new URL('infra/docker/Dockerfile', root), 'utf8');
    const stages = recipe.split(/^FROM /m).slice(1);
    /** The last word about it, here or in the stage this one is built on. */
    const userOf = (name: string): string | undefined => {
      const stage = stages.find((text) => text.match(/^\S+ AS (\S+)/)?.[1] === name);
      const user = stage
        ?.match(/^USER (\S+)/gm)
        ?.at(-1)
        ?.slice('USER '.length);
      return user ?? (stage && userOf(stage.split(' ', 1)[0] ?? ''));
    };
    for (const target of ['service', 'web']) expect(userOf(target)).toMatch(ORDINARY_USER);
  });

  const images = [server, demo, local]
    .flatMap((compose) => Object.values(compose.services))
    .map(({ image }) => image)
    .filter((image) => !image.startsWith('seans/'));

  it('are fixed to one exact version, the same everywhere', () => {
    const versions = new Map<string, Set<string>>();
    for (const image of images) {
      expect(image).toMatch(EXACT_VERSION);
      const [name, version] = image.split(':') as [string, string];
      versions.set(name, (versions.get(name) ?? new Set()).add(version));
    }
    for (const [name, found] of versions) expect([...found], name).toHaveLength(1);
  });
});
