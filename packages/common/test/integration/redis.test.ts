import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { ReadThroughCache } from '../../src/cache.js';
import { RateLimiter } from '../../src/rate-limit.js';
import { createRedis } from '../../src/redis.js';
import { eventually, testLogger, testUrls, uniqueName } from '../../src/testing.js';

const redis = createRedis(testUrls.redis, 'test', testLogger);
const down = createRedis('redis://127.0.0.1:1', 'down', testLogger);
afterAll(() => {
  redis.disconnect();
  down.disconnect();
});

describe('a connection', () => {
  it('is replaced after it has gone silent', async () => {
    let connections = 0;
    let isSilent = false;
    const heardLater: string[] = [];
    const server = createServer((socket) => {
      const isFirst = ++connections === 1;
      socket.on('error', () => {});
      socket.on('data', (data) => {
        if (isFirst && isSilent) return;
        if (!isFirst) heardLater.push(String(data));
        const commands = String(data).match(/^\*\d+\r$/gm) ?? [];
        socket.write('+OK\r\n'.repeat(commands.length));
      });
    }).listen(0);
    onTestFinished(() => void server.close());
    await once(server, 'listening');

    const { port } = server.address() as AddressInfo;
    const client = createRedis(`redis://127.0.0.1:${port}`, 'silent', testLogger);
    onTestFinished(() => client.disconnect());
    expect(await client.get('key')).toBe('OK');
    isSilent = true;
    await expect(client.incr('hits')).rejects.toThrow('timed out');
    await eventually(async () => expect(await client.get('key')).toBe('OK'));
    expect(connections).toBe(2);
    // The caller was told that it had failed, so it must not happen after all.
    expect(heardLater.join()).not.toContain('hits');
  });
});

describe('RateLimiter', () => {
  const limit = { name: 'test', max: 3, windowSeconds: 60 };

  it('lets the first ones pass and says when to come back', async () => {
    const limiter = new RateLimiter(redis, testLogger);
    const who = uniqueName('ip');
    for (let i = 0; i < 3; i++) {
      expect(await limiter.hit(limit, who)).toEqual({ allowed: true });
    }
    const refused = await limiter.hit(limit, who);
    expect(refused).toMatchObject({ allowed: false });
    if (!refused.allowed) expect(refused.retryAfterSeconds).toBeGreaterThan(50);
    expect(await limiter.hit(limit, uniqueName('ip'))).toEqual({ allowed: true });
  });

  it('counts exactly under concurrency', async () => {
    const limiter = new RateLimiter(redis, testLogger);
    const who = uniqueName('ip');
    const results = await Promise.all(Array.from({ length: 20 }, () => limiter.hit(limit, who)));
    expect(results.filter((r) => r.allowed)).toHaveLength(3);
  });

  it('ends also when the window is not a whole number of milliseconds', async () => {
    const limiter = new RateLimiter(redis, testLogger);
    const once = { name: 'test', max: 1, windowSeconds: 60.0005 };
    const who = uniqueName('ip');
    await limiter.hit(once, who);
    expect(await limiter.hit(once, who)).toMatchObject({ allowed: false });
    expect(await redis.pttl(`rl:test:${who}`)).toBeGreaterThan(50_000);
  });

  it('lets everyone pass when Redis is down', async () => {
    expect(await new RateLimiter(down, testLogger).hit(limit, 'x')).toEqual({ allowed: true });
  });
});

describe('ReadThroughCache', () => {
  const cache = new ReadThroughCache(redis, 'test', testLogger);
  let key: string;
  beforeEach(() => {
    key = uniqueName('film');
  });
  const policy = { ttlSeconds: 60, staleSeconds: 60 };

  it('loads once and then answers from the cache', async () => {
    const load = vi.fn().mockResolvedValue({ title: 'Sintel' });
    expect(await cache.get(key, policy, load)).toEqual({ title: 'Sintel' });
    expect(await cache.get(key, policy, load)).toEqual({ title: 'Sintel' });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shares one load between concurrent misses', async () => {
    const load = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return 1;
    });
    await Promise.all(Array.from({ length: 50 }, () => cache.get(key, policy, load)));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('serves the old value while one caller fetches the new one', async () => {
    let version = 1;
    const load = vi.fn(async () => version);
    const short = { ttlSeconds: 0.02, staleSeconds: 60 };
    await cache.get(key, short, load);
    version = 2;
    await new Promise((resolve) => setTimeout(resolve, 40));

    const answers = await Promise.all(
      Array.from({ length: 20 }, () => cache.get(key, short, load)),
    );
    expect(new Set(answers)).toEqual(new Set([1]));
    await eventually(async () => expect(load).toHaveBeenCalledTimes(2));
    await eventually(async () => expect(await cache.get(key, policy, load)).toBe(2));
  });

  it('remembers that something does not exist', async () => {
    const load = vi.fn().mockResolvedValue(null);
    await cache.get(key, policy, load);
    expect(await cache.get(key, policy, load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not bring back what was forgotten while it was loading, here or elsewhere', async () => {
    const elsewhere = new ReadThroughCache(redis, 'other', testLogger);
    let answer = (_: string) => {};
    const slowly = vi.fn(() => new Promise<string>((resolve) => (answer = resolve)));
    const first = elsewhere.get(key, policy, slowly);
    await eventually(async () => expect(slowly).toHaveBeenCalled());

    await cache.forget(key);
    // Whoever asks now must not be given the answer to the old question.
    expect(await elsewhere.get(key, policy, async () => 'new')).toBe('new');
    answer('old');
    expect(await first).toBe('old');
    for (const each of [cache, elsewhere]) {
      expect(await each.get(key, policy, async () => 'new')).toBe('new');
    }
  });

  it('forgets a group at once, whatever its keys are', async () => {
    const group = uniqueName('lists');
    const grouped = { ...policy, group };
    const keys = [key, uniqueName('list')];
    for (const each of keys) await cache.get(each, grouped, async () => 'old');
    await cache.get(`${key}:other`, policy, async () => 'old');
    await cache.forget(group);
    for (const each of keys) expect(await cache.get(each, grouped, async () => 'new')).toBe('new');
    expect(await cache.get(`${key}:other`, policy, async () => 'new')).toBe('old');
  });

  it('does not trust a value after Redis has thrown away what said that it is old', async () => {
    const grouped = { ...policy, group: uniqueName('lists') };
    await cache.get(key, grouped, async () => 'old');
    await cache.forget(grouped.group);
    await redis.del(`mark:${grouped.group}`);
    expect(await cache.get(key, grouped, async () => 'new')).toBe('new');
  });

  it('does not keep what took too long to load', async () => {
    onTestFinished(() => void vi.useRealTimers());
    const load = async () => {
      vi.setSystemTime(Date.now() + 10_000);
      return 'old';
    };
    expect(await cache.get(key, policy, load)).toBe('old');
    expect(await cache.get(key, policy, async () => 'new')).toBe('new');
  });

  it('gives the same shape the first time and from the cache', async () => {
    const names = ['Ana', undefined] as const;
    const load = async () => ({ releaseAt: new Date(0), year: undefined, names });
    const fresh = await cache.get(key, policy, load);
    expect(fresh).toStrictEqual({ releaseAt: '1970-01-01T00:00:00.000Z', names: ['Ana', null] });
    expect(await cache.get(key, policy, load)).toStrictEqual(fresh);
    // The type says the same, and that `year` may be missing.
    interface Expected {
      releaseAt: string;
      names: ('Ana' | null)[];
    }
    expectTypeOf(fresh).toExtend<Expected>();
    expectTypeOf<Expected>().toExtend<typeof fresh>();
  });

  it('reads from the source when Redis is down', async () => {
    const broken = new ReadThroughCache(down, 'down', testLogger);
    expect(await broken.get(key, policy, async () => 'fresh')).toBe('fresh');
  });
});
