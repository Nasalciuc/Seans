import { baseConfig, loadConfig, port } from '@seans/common/config';
import { z } from 'zod';

const schema = z.object({
  ...baseConfig,
  GRPC_PORT: port(50053),
  DATABASE_URL: z.string().min(1),
  REDIS_CACHE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  /** "API Read Access Token" from themoviedb.org. Without it, everything but the import works. */
  TMDB_TOKEN: z.string().optional(),
  TMDB_API_URL: z.url().default('https://api.themoviedb.org/3'),
});

export type Config = z.output<typeof schema>;
export const readConfig = (env?: Record<string, string | undefined>): Config =>
  loadConfig(schema, env);

export const CONFIG = Symbol('config');
