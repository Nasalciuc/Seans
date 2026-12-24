import {
  type BeforeApplicationShutdown,
  type DynamicModule,
  Global,
  Inject,
  Injectable,
  Module,
  type OnApplicationShutdown,
  type Provider,
} from '@nestjs/common';
import { createDatabase, type DatabaseHandle } from './db.js';
import { EventBus } from './events.js';
import type { Logger } from './logger.js';
import { RateLimiter } from './rate-limit.js';
import { createRedis, type Redis } from './redis.js';

const LOGGER = Symbol('logger');
const DATABASE = Symbol('database');
const DATABASE_HANDLE = Symbol('database handle');
const REDIS_STATE = Symbol('redis state');
const REDIS_CACHE = Symbol('redis cache');

export const InjectLogger = () => Inject(LOGGER);
export const InjectDb = () => Inject(DATABASE);
/** Codes, counters, levers: losing it is noticed. */
export const InjectRedisState = () => Inject(REDIS_STATE);
/** Copies of public data: it may be emptied at any time. */
export const InjectRedisCache = () => Inject(REDIS_CACHE);

export interface InfraOptions {
  name: string;
  logger: Logger;
  database?: { url: string; schema: Record<string, unknown> };
  redisStateUrl?: string;
  redisCacheUrl?: string;
  rabbitmqUrl?: string;
}

/**
 * No new events first, and the ones in work are finished while everything still runs, in this
 * module and in the others. The connections go last.
 */
@Injectable()
class ConnectionCloser implements BeforeApplicationShutdown, OnApplicationShutdown {
  constructor(
    @Inject(EventBus) private readonly bus: EventBus | null,
    @Inject(DATABASE_HANDLE) private readonly database: DatabaseHandle<never> | null,
    @InjectRedisState() private readonly state: Redis | null,
    @InjectRedisCache() private readonly cache: Redis | null,
  ) {}

  async beforeApplicationShutdown(): Promise<void> {
    await this.bus?.stopConsuming();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.bus?.close();
    await this.database?.pool.end();
    this.state?.disconnect();
    this.cache?.disconnect();
  }
}

/** Opens what the service declares, and closes it when the service stops. */
@Global()
@Module({})
export class InfraModule {
  static register(options: InfraOptions): DynamicModule {
    const { name, logger, database, redisStateUrl, redisCacheUrl, rabbitmqUrl } = options;
    const providers: Provider[] = [
      { provide: LOGGER, useValue: logger },
      {
        provide: DATABASE_HANDLE,
        useFactory: () => (database ? createDatabase({ ...database, name, logger }) : null),
      },
      {
        provide: DATABASE,
        inject: [DATABASE_HANDLE],
        useFactory: (handle: DatabaseHandle<never> | null) => handle?.db ?? null,
      },
      {
        provide: REDIS_STATE,
        useFactory: () => (redisStateUrl ? createRedis(redisStateUrl, name, logger) : null),
      },
      {
        provide: REDIS_CACHE,
        useFactory: () => (redisCacheUrl ? createRedis(redisCacheUrl, name, logger) : null),
      },
      {
        provide: RateLimiter,
        inject: [REDIS_STATE],
        useFactory: (redis: Redis | null) => redis && new RateLimiter(redis, logger),
      },
      {
        provide: EventBus,
        useFactory: () => (rabbitmqUrl ? new EventBus(rabbitmqUrl, name, logger) : null),
      },
    ];
    return {
      module: InfraModule,
      providers: [...providers, ConnectionCloser],
      exports: [LOGGER, DATABASE, REDIS_STATE, REDIS_CACHE, RateLimiter, EventBus],
    };
  }
}
