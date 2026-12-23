import type { Redis } from 'ioredis';
import type { Logger } from './logger.js';
import { cacheRequests } from './metrics.js';

interface Entry<T> {
  value: T;
  /** After this moment the value is still served, but someone goes to fetch a new one. */
  freshUntil: number;
}

export interface CachePolicy {
  ttlSeconds: number;
  /** For "there is no such thing": shorter, because it may appear any moment. */
  missingTtlSeconds?: number;
  /** How long an old value may be served while it is refreshed. */
  staleSeconds: number;
}

const REFRESH_LOCK_MS = 5000;

/** One second, give or take 10%. */
const jitterMs = () => 900 + Math.random() * 200;

/**
 * Read-through cache for public data.
 *
 * - A popular key that expires is recomputed once; everyone else gets the old value.
 * - Lifetimes vary by ±10%, so keys written together do not expire together.
 * - If Redis is down, reads go to the source. The page is slower, not broken.
 */
export class ReadThroughCache {
  private readonly loading = new Map<string, Promise<unknown>>();

  constructor(
    private readonly redis: Redis,
    private readonly name: string,
    private readonly logger: Logger,
  ) {}

  async get<T>(key: string, policy: CachePolicy, load: () => Promise<T>): Promise<T> {
    const entry = await this.read<T>(key);
    if (!entry) return this.loadOnce(key, policy, load);
    if (entry.freshUntil > Date.now()) {
      cacheRequests.inc({ cache: this.name, result: 'hit' });
      return entry.value;
    }
    cacheRequests.inc({ cache: this.name, result: 'stale' });
    void this.refresh(key, policy, load);
    return entry.value;
  }

  async forget(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.redis.del(...keys).catch((error) => {
      this.logger.warn({ err: error }, 'cache delete failed');
    });
  }

  private async read<T>(key: string): Promise<Entry<T> | null> {
    try {
      const raw = await this.redis.get(key);
      if (raw) return JSON.parse(raw) as Entry<T>;
      cacheRequests.inc({ cache: this.name, result: 'miss' });
    } catch {
      cacheRequests.inc({ cache: this.name, result: 'error' });
    }
    return null;
  }

  /** Concurrent misses in this process share one load. */
  private loadOnce<T>(key: string, policy: CachePolicy, load: () => Promise<T>): Promise<T> {
    const pending = this.loading.get(key) as Promise<T> | undefined;
    if (pending) return pending;
    const promise = load()
      .then(async (value) => {
        await this.write(key, value, policy);
        return value;
      })
      .finally(() => this.loading.delete(key));
    this.loading.set(key, promise);
    return promise;
  }

  /** The lock is shared by all instances, so an expired key costs one query, not one per instance. */
  private async refresh<T>(key: string, policy: CachePolicy, load: () => Promise<T>) {
    try {
      const won = await this.redis.set(`lock:${key}`, '1', 'PX', REFRESH_LOCK_MS, 'NX');
      if (won) await this.loadOnce(key, policy, load);
    } catch (error) {
      this.logger.warn({ err: error, key }, 'cache refresh failed');
    }
  }

  private async write<T>(key: string, value: T, policy: CachePolicy): Promise<void> {
    const { ttlSeconds, missingTtlSeconds = ttlSeconds } = policy;
    const ttlMs = (value === null ? missingTtlSeconds : ttlSeconds) * jitterMs();
    const entry: Entry<T> = { value, freshUntil: Date.now() + ttlMs };
    const expiresIn = Math.ceil(ttlMs + policy.staleSeconds * 1000);
    await this.redis.set(key, JSON.stringify(entry), 'PX', expiresIn).catch(() => {});
  }
}
