import type { Redis } from 'ioredis';
import type { Logger } from './logger.js';
import { rateLimited } from './metrics.js';

export interface Limit {
  /** Shows up in metrics and in the Redis key. */
  name: string;
  max: number;
  windowSeconds: number;
}

export type LimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

// One round trip, and the window always gets an expiry.
const HIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }
`;

/** Fixed windows in Redis, shared by all instances. If Redis is down, requests pass. */
export class RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  async hit(limit: Limit, subject: string): Promise<LimitResult> {
    const key = `rl:${limit.name}:${subject}`;
    try {
      // Redis takes only whole milliseconds. A window it refuses would never end.
      const window = Math.round(limit.windowSeconds * 1000);
      const [count, ttl] = (await this.redis.eval(HIT, 1, key, window)) as [number, number];
      if (count <= limit.max) return { allowed: true };
      rateLimited.inc({ limit: limit.name });
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(ttl / 1000)) };
    } catch (error) {
      this.logger.warn({ err: error, limit: limit.name }, 'rate limit skipped');
      return { allowed: true };
    }
  }
}
