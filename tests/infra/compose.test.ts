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
  ports?: string[];
  networks?: string[] | Record<string, unknown>;
  volumes?: string[];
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

const server = load('compose.yaml');
const demo = load('compose.override.yaml');
const local = load('compose.infra.yaml');

/** Down to the last number. Postgres has only two of them. */
const EXACT_VERSION = /^(postgres:\d+|[\w./-]+:v?\d+\.\d+)\.\d+(-[a-z][\w-]*)?$/;

/** Anyone but root, by name or by number. */
const ORDINARY_USER = /^(?!(root|0+)(:|$))\w/;

const servicesOf = (compose: Compose) => Object.entries(compose.services);
const networksOf = ({ networks = [] }: Service) =>
  (Array.isArray(networks) ? networks : Object.keys(networks)).toSorted();
const membersOf = (network: string) =>
  servicesOf(server)
    .filter(([, service]) => networksOf(service).includes(network))
    .map(([name]) => name)
    .toSorted();

describe('on a server', () => {
  it('only Traefik can be reached from outside', () => {
    const open = servicesOf(server).filter(([, { ports }]) => ports?.length);
    expect(open.map(([name]) => name)).toEqual(['traefik']);
    expect(server.services.traefik?.ports).toHaveLength(1);
  });

  it('every network is closed, except the way in and the way out', () => {
    const open = Object.entries(server.networks ?? {}).filter(([, network]) => !network?.internal);
    expect(open.map(([name]) => name).toSorted()).toEqual(['outbound', 'public']);
    expect(membersOf('public')).toEqual(['traefik']);
    expect(membersOf('outbound')).toEqual(['catalog', 'notification']);
  });

  it('the databases are seen only by the services that own them', () => {
    for (const name of ['postgres', 'rabbitmq', 'redis-cache']) {
      expect(networksOf(server.services[name] as Service), name).toEqual(['data']);
    }
    expect(membersOf('data')).not.toContain('gateway');
    expect(membersOf('data')).not.toContain('traefik');
  });

  it('the site sees only Traefik and the public API', () => {
    expect(networksOf(server.services.web as Service)).toEqual(['site']);
    expect(membersOf('site')).toEqual(['gateway', 'traefik', 'web']);
  });

  it.each(servicesOf(server))('%s runs with as little power as possible', (_name, service) => {
    expect(service.read_only).toBe(true);
    expect(service.cap_drop).toEqual(['ALL']);
    expect(service.security_opt).toContain('no-new-privileges:true');
    expect(service.mem_limit).toBeDefined();
    expect(service.privileged ?? service.network_mode ?? service.pid).toBeUndefined();
    expect(service.volumes?.join() ?? '').not.toContain('docker.sock');
    // Our own images say who they run as in the recipe, which is checked below.
    const isOurs = service.image.startsWith('seans/');
    if (service.user !== undefined || !isOurs) expect(service.user).toMatch(ORDINARY_USER);
  });

  it.each(servicesOf(server))(
    '%s gets its secrets as files, and only its own',
    (_name, service) => {
      const mounted = (service.secrets ?? []).map((s) => (typeof s === 'string' ? s : s.source));
      expect(Object.keys(server.secrets ?? {})).toEqual(expect.arrayContaining(mounted));
      for (const [variable, value] of Object.entries(service.environment ?? {})) {
        expect(value, `${variable} holds a password`).not.toMatch(/:\/\/[^/]*:[^/]*@/);
        if (!variable.endsWith('_FILE')) continue;
        expect(mounted).toContain(value.replace('/run/secrets/', ''));
      }
    },
  );
});

describe('on this computer', () => {
  it.each([...servicesOf(demo), ...servicesOf(local)])(
    'what %s opens cannot be reached from the network',
    (_name, { ports = [] }) => {
      for (const port of ports) expect(port).toMatch(/^127\.0\.0\.1:/);
    },
  );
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

  const images = [server, demo, local]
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
