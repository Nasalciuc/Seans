import { baseConfig, csv, loadConfig, port } from '@seans/common/config';
import { z } from 'zod';

const schema = z.object({
  ...baseConfig,
  HTTP_PORT: port(4000),
  AUTH_URL: z.string().min(1),
  USERS_URL: z.string().min(1),
  CATALOG_URL: z.string().min(1),
  RATING_URL: z.string().min(1),
  REDIS_STATE_URL: z.string().min(1),
  /** Checks tokens, cannot make them. Holds two keys while one is being replaced. */
  ACCESS_PUBLIC_KEYS: z.string().min(1),
  COOKIE_SECURE: z.stringbool().default(true),
  TRUSTED_PROXIES: csv(),
  /** Interactive documentation at /api/docs. */
  API_DOCS: z.stringbool().default(false),
});

export type Config = z.output<typeof schema>;
export const readConfig = (env?: Record<string, string | undefined>): Config =>
  loadConfig(schema, env);

export const CONFIG = Symbol('config');
