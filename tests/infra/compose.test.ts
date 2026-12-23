import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The rules that keep the system closed, checked where they are broken most easily: in a
 * Compose file edited in a hurry. One copied `ports: "5432:5432"` puts a database on the
 * internet, even on a server whose firewall says otherwise.
 */

interface Service {
  image: string;
  user?: string;
  ports?: unknown[];
  networks?: string[] | Record<string, unknown>;
  volumes?: unknown[];
  secrets?: (string | { source: string })[];
  environment?: Record<string, string>;
  read_only?: boolean;
  cap_drop?: string[];
  security_opt?: string[];
  mem_limit?: string;
  privileged?: boolean;
  network_mode?: string;
  pid?: string;
}
interface Compose {
  services: Record<string, Service>;
  networks?: Record<string, { internal?: boolean } | null>;
  secrets?: Record<string, { file: string }>;
}

const load = (name: string) =>
  parse(readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8'), {
    merge: true,
  }) as Compose;

/** As Compose puts two files together: maps are merged, lists grow, anything else is replaced. */
function merge(base: unknown, added: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(added)) return [...base, ...added];
  if (!isMap(base) || !isMap(added)) return added ?? base;
  const names = new Set([...Object.keys(base), ...Object.keys(added)]);
  return Object.fromEntries([...names].map((name) => [name, merge(base[name], added[name])]));
}
const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const server = load('compose.yaml');
/** What `pnpm start` runs: the same, and what the demo adds to it. */
const demo = merge(server, load('compose.override.yaml')) as Compose;
const local = load('compose.infra.yaml');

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
const networksOf = ({ networks = [] }: Service) =>
  Array.isArray(networks) ? networks : Object.keys(networks);
const secretsOf = ({ secrets = [] }: Service) =>
  secrets.map((secret) => (typeof secret === 'string' ? secret : secret.source));
const isOnlyForThisComputer = (port: unknown) =>
  typeof port === 'string' && port.startsWith('127.0.0.1:');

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
    const open = Object.entries(system.networks ?? {}).filter(([, network]) => !network?.internal);
    expect(open.map(([name]) => name).toSorted()).toEqual(['outbound', 'public']);
    expect(membersOf('public')).toEqual(['traefik']);
    expect(membersOf('outbound')).toEqual(
      ['catalog', 'notification', ...guests.outbound].toSorted(),
    );
  });

  it('the databases are seen only by the services that own them', () => {
    const stores = ['postgres', 'rabbitmq', 'redis-cache'];
    for (const name of stores) {
      expect(networksOf(system.services[name] as Service), name).toEqual(['data']);
    }
    const migrations = OWNERS.map((name) => `${name}-migrate`);
    expect(membersOf('data')).toEqual([...OWNERS, ...migrations, ...stores].toSorted());
  });

  it('the site sees only Traefik and the public API', () => {
    expect(networksOf(system.services.web as Service)).toEqual(['site']);
    expect(membersOf('site')).toEqual(['gateway', 'traefik', 'web']);
  });

  it('each secret is read only by whoever needs it', () => {
    const readers = Object.keys(system.secrets ?? {}).map((secret) => [
      secret,
      namesOf((service) => secretsOf(service).includes(secret)),
    ]);
    const token = { tmdb_token: ['catalog', ...guests.tmdb_token] };
    expect(Object.fromEntries(readers)).toEqual({ ...READERS, ...token });
  });

  it.each(servicesOf(system))('%s runs with as little power as possible', (_name, service) => {
    expect(service.read_only).toBe(true);
    expect(service.cap_drop).toEqual(['ALL']);
    expect(service.security_opt).toContain('no-new-privileges:true');
    expect(service.mem_limit).toBeDefined();
    expect(service.privileged ?? service.network_mode ?? service.pid).toBeUndefined();
    // Whoever holds it is root on the machine. It can be written in more than one way.
    expect(JSON.stringify(service.volumes ?? [])).not.toContain('docker.sock');
    // Our own images say who they run as in the recipe, which is checked below.
    const isOurs = service.image.startsWith('seans/');
    if (service.user !== undefined || !isOurs) expect(service.user).toMatch(ORDINARY_USER);
  });

  it.each(servicesOf(system))('%s gets its secrets as files', (_name, service) => {
    for (const [variable, value] of Object.entries(service.environment ?? {})) {
      expect(value, `${variable} holds a password`).not.toMatch(/:\/\/[^/]*:[^/]*@/);
      if (!variable.endsWith('_FILE')) continue;
      expect(secretsOf(service)).toContain(value.replace('/run/secrets/', ''));
    }
  });
});

describe('the databases for tests', () => {
  it.each(servicesOf(local))('%s cannot be reached from the network', (_name, { ports = [] }) => {
    expect(ports.filter((port) => !isOnlyForThisComputer(port))).toEqual([]);
  });
});

describe('images', () => {
  it('of ours run as an ordinary user', () => {
    const recipe = readFileSync(new URL('../../infra/docker/Dockerfile', import.meta.url), 'utf8');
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

  const images = [demo, local]
    .flatMap((compose) => Object.values(compose.services))
    .map(({ image }) => image)
    .filter((image) => image && !image.startsWith('seans/'));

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
