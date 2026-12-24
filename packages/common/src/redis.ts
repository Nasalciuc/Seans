import { Redis } from 'ioredis';
import type { Logger } from './logger.js';

export type { Redis } from 'ioredis';

/**
 * A Redis that answers slowly must not hold requests open: 200 ms, then the caller
 * decides what a missing answer means. After a second without a word the connection is
 * replaced, because the questions it still waits for would only pile up in memory.
 */
export function createRedis(url: string, name: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    connectionName: name,
    commandTimeout: 200,
    socketTimeout: 1000,
    // Whoever asked has gone on without the answer. Sent once more, a hit would count twice.
    autoResendUnfulfilledCommands: false,
    // Valkey has no such notifications, and a server that has them could lift both limits.
    maintNotifications: 'disabled',
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 200, 5000),
  });
  let failing = false;
  redis.on('error', (error: Error) => {
    if (!failing) logger.error({ err: error, redis: name }, 'redis connection lost');
    failing = true;
  });
  redis.on('ready', () => {
    if (failing) logger.info({ redis: name }, 'redis connection restored');
    failing = false;
  });
  return redis;
}
