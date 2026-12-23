import type { Redis } from 'ioredis';
import type { Logger } from './logger.js';
import { cacheRequests } from './metrics.js';

/**
 * A value after a trip through JSON: dates come back as text, and gaps in a list as null. Big
 * integers cannot go: the first load that has one fails, and says so.
 */
export type Stored<T> = T extends bigint
  ? never
  : T extends Date
    ? string
    : T extends (infer Item)[]
      ? Stored<Item extends undefined ? null : Item>[]
      : T extends object
        ? { [K in keyof T]: Stored<T[K]> }
        : T;

interface Entry<T> {
  value: Stored<T>;
  /** After this moment the value is still served, but someone goes to fetch a new one. */
  freshUntil: number;
  /** The mark that was in place when the value started to load. */
  mark: string;
}

export interface CachePolicy {
  ttlSeconds: number;
  /** For "there is no such thing": shorter, because it may appear any moment. */
  missingTtlSeconds?: number;
  /** How long an old value may be served while it is refreshed. */
  staleSeconds: number;
  /** Values forgotten together, under this name. Without it, each one goes by its own key. */
  group?: string;
}

/**
 * More than a load needs: the database gives up after 2 seconds of waiting and 2 of work. What
 * takes longer all the same is not kept, because somebody else may have a newer value by then.
 */
const LONGEST_LOAD_MS = 10_000;
const HOUR_MS = 60 * 60 * 1000;
/** No value is kept longer, whatever its policy says. */
const LONGEST_MS = 24 * HOUR_MS;
/** A mark outlives every value it made invalid, also one that was still loading back then. */
const MARK_MS = LONGEST_MS + HOUR_MS;

/** One second, give or take 10%. */
const jitterMs = () => 900 + Math.random() * 200;
const markKey = (name: string) => `mark:${name}`;

/**
 * Read-through cache for public data.
 *
 * - A popular key that expires is recomputed once; everyone else gets the old value.
 * - Lifetimes vary by ±10%, so keys written together do not expire together.
 * - What was forgotten does not come back, not even from a load that had already started, here
 *   or on another instance: every value remembers the mark it was loaded under, and `forget`
 *   changes the mark.
 * - If Redis is down, reads go to the source. The page is slower, not broken.
 */
export class ReadThroughCache {
  private readonly loading = new Map<string, Promise<unknown>>();

  constructor(
    private readonly redis: Redis,
    private readonly name: string,
    private readonly logger: Logger,
  ) {}

  /** For "there is no such thing", `load` gives null: JSON has no `undefined`. */
  async get<T extends NonNullable<unknown> | null>(
    key: string,
    policy: CachePolicy,
    load: () => Promise<T>,
  ): Promise<Stored<T>> {
    const { entry, mark } = await this.read<T>(key, policy.group ?? key);
    if (!entry) return this.loadOnce(key, mark, policy, load);
    if (entry.freshUntil > Date.now()) {
      cacheRequests.inc({ cache: this.name, result: 'hit' });
      return entry.value;
    }
    cacheRequests.inc({ cache: this.name, result: 'stale' });
    void this.refresh(key, mark, policy, load);
    return entry.value;
  }

  /** Keys or groups. */
  async forget(...names: string[]): Promise<void> {
    const mark = crypto.randomUUID();
    const change = this.redis.multi();
    for (const name of names) change.set(markKey(name), mark, 'PX', MARK_MS).del(name);
    await change.exec().catch((error) => {
      this.logger.warn({ err: error, names }, 'the cache keeps old values for a while');
    });
  }

  /** The mark is null when Redis does not answer: then nothing is written either. */
  private async read<T>(
    key: string,
    group: string,
  ): Promise<{ entry: Entry<T> | null; mark: string | null }> {
    try {
      const [raw, mark] = await this.redis.mget(key, markKey(group));
      const entry = raw ? (JSON.parse(raw) as Entry<T>) : null;
      const current = mark ?? '';
      if (entry?.mark === current) return { entry, mark: current };
      cacheRequests.inc({ cache: this.name, result: 'miss' });
      return { entry: null, mark: current };
    } catch {
      cacheRequests.inc({ cache: this.name, result: 'error' });
      return { entry: null, mark: null };
    }
  }

  /** Concurrent misses in this process share one load, unless something was forgotten between them. */
  private loadOnce<T>(
    key: string,
    mark: string | null,
    policy: CachePolicy,
    load: () => Promise<T>,
  ): Promise<Stored<T>> {
    const id = `${mark} ${key}`;
    const pending = this.loading.get(id) as Promise<Stored<T>> | undefined;
    if (pending) return pending;
    const startedAt = Date.now();
    const promise = load()
      .then(async (loaded) => {
        // Through JSON at once: the first answer looks exactly like the ones from the cache.
        const value = JSON.parse(JSON.stringify(loaded)) as Stored<T>;
        const isInTime = Date.now() - startedAt < LONGEST_LOAD_MS;
        if (mark !== null && isInTime) await this.write(key, { value, mark }, policy);
        return value;
      })
      .finally(() => this.loading.delete(id));
    this.loading.set(id, promise);
    return promise;
  }

  /** The lock is shared by all instances, so an expired key costs one query, not one per instance. */
  private async refresh<T>(
    key: string,
    mark: string | null,
    policy: CachePolicy,
    load: () => Promise<T>,
  ) {
    try {
      const won = await this.redis.set(`lock:${key}`, '1', 'PX', LONGEST_LOAD_MS, 'NX');
      if (won) await this.loadOnce(key, mark, policy, load);
    } catch (error) {
      this.logger.warn({ err: error, key }, 'cache refresh failed');
    }
  }

  private async write<T>(
    key: string,
    { value, mark }: Pick<Entry<T>, 'value' | 'mark'>,
    policy: CachePolicy,
  ): Promise<void> {
    const { ttlSeconds, missingTtlSeconds = ttlSeconds } = policy;
    const ttlMs = (value === null ? missingTtlSeconds : ttlSeconds) * jitterMs();
    const entry: Entry<T> = { value, mark, freshUntil: Date.now() + ttlMs };
    const expiresIn = Math.min(Math.ceil(ttlMs + policy.staleSeconds * 1000), LONGEST_MS);
    await this.redis.set(key, JSON.stringify(entry), 'PX', expiresIn).catch(() => {});
  }
}
