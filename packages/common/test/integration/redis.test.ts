import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('reads from the source when Redis is down', async () => {
    const broken = new ReadThroughCache(down, 'down', testLogger);
    expect(await broken.get(key, policy, async () => 'fresh')).toBe('fresh');
  });
});
