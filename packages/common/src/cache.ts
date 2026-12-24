import type { Redis } from 'ioredis';
import type { Logger } from './logger.js';
import { cacheRequests } from './metrics.js';

/**
 * Plain data after a trip through JSON. Dates come back as text, gaps in a list as null, and keys
 * without a value not at all. Big integers cannot go: the first load that has one fails.
 */
export type Stored<T> = T extends bigint
  ? never
  : T extends Date
    ? string
    : T extends readonly (infer Item)[]
      ? Stored<Item extends undefined ? null : Item>[]
      : T extends object
        ? StoredObject<T>
        : T;

type StoredObject<T> = { [K in keyof T as undefined extends T[K] ? never : K]: Stored<T[K]> } & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Stored<T[K]>;
};

interface Entry<T> {
  value: Stored<T>;
  /** After this moment the value is still served, but someone goes to fetch a new one. */
  freshUntil: number;
  /** The mark that was in place when the value started to load. */
  mark: string;
}

/** What a load needs to know about its beginning, to keep its value at the end. */
interface Start {
  mark: string;
  at: number;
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
/** A value ends with its mark, so in two hours everything is loaded again at least once. */
const MARK_MS = 2 * 60 * 60 * 1000;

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
 *   changes the mark. If Redis throws a mark away to make room, its values are worth nothing.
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
    const { entry, start } = await this.read<T>(key, policy.group ?? key);
    if (!entry) return this.loadOnce(key, start, policy, load);
    if (entry.freshUntil > Date.now()) {
      cacheRequests.inc({ cache: this.name, result: 'hit' });
      return entry.value;
    }
    cacheRequests.inc({ cache: this.name, result: 'stale' });
    void this.refresh(key, start, policy, load);
    return entry.value;
  }

  /** Groups, and keys that are in none. */
  async forget(...names: string[]): Promise<void> {
    const mark = crypto.randomUUID();
    const change = this.redis.multi();
    for (const name of names) change.set(markKey(name), mark, 'PX', MARK_MS).del(name);
    await change.exec().catch((error) => {
      this.logger.warn({ err: error, names }, 'the cache keeps old values for a while');
    });
  }

  /** Without a start when Redis does not answer: then nothing is written either. */
  private async read<T>(
    key: string,
    group: string,
  ): Promise<{ entry: Entry<T> | null; start: Start | null }> {
    const at = Date.now();
    try {
      const [raw, known] = await this.redis.mget(key, markKey(group));
      const mark = known ?? (await this.newMark(group));
      const start = { mark, at };
      const entry = raw ? (JSON.parse(raw) as Entry<T>) : null;
      if (entry?.mark === mark) return { entry, start };
      cacheRequests.inc({ cache: this.name, result: 'miss' });
      return { entry: null, start };
    } catch {
      cacheRequests.inc({ cache: this.name, result: 'error' });
      return { entry: null, start: null };
    }
  }

  /** Another one if somebody was faster. */
  private async newMark(group: string): Promise<string> {
    const mark = crypto.randomUUID();
    return (await this.redis.set(markKey(group), mark, 'PX', MARK_MS, 'NX', 'GET')) ?? mark;
  }

  /** Concurrent misses in this process share one load, unless something was forgotten between them. */
  private loadOnce<T>(
    key: string,
    start: Start | null,
    policy: CachePolicy,
    load: () => Promise<T>,
  ): Promise<Stored<T>> {
    const id = `${start?.mark} ${key}`;
    const pending = this.loading.get(id) as Promise<Stored<T>> | undefined;
    if (pending) return pending;
    const promise = load()
      .then(async (loaded) => {
        // Through JSON at once: the first answer looks exactly like the ones from the cache.
        const value = JSON.parse(JSON.stringify(loaded)) as Stored<T>;
        if (start && Date.now() - start.at < LONGEST_LOAD_MS) {
          await this.write(key, { value, mark: start.mark }, policy);
        }
        return value;
      })
      .finally(() => this.loading.delete(id));
    this.loading.set(id, promise);
    return promise;
  }

  /** The lock is shared by all instances, so an expired key costs one query, not one per instance. */
  private async refresh<T>(
    key: string,
    start: Start | null,
    policy: CachePolicy,
    load: () => Promise<T>,
  ) {
    try {
      const won = await this.redis.set(`lock:${key}`, '1', 'PX', LONGEST_LOAD_MS, 'NX');
      if (won) await this.loadOnce(key, start, policy, load);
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
    const expiresIn = Math.ceil(ttlMs + policy.staleSeconds * 1000);
    await this.redis.set(key, JSON.stringify(entry), 'PX', expiresIn).catch(() => {});
  }
}
