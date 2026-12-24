import { baseConfig, csv, loadConfig, port, seconds } from '@seans/common/config';
import { z } from 'zod';

const DAY = 24 * 60 * 60;
/** Two tabs can refresh in the same second. The slower one is not a thief. */
export const CONCURRENT_TAB_SECONDS = 60;

const schema = z.object({
  ...baseConfig,
  HTTP_PORT: port(4001),
  GRPC_PORT: port(50051),
  DATABASE_URL: z.string().min(1),
  REDIS_STATE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),

  /** Ed25519, PEM. Only this service can issue access tokens. */
  ACCESS_PRIVATE_KEY: z.string().min(1),
  /** The first one signs; the others still verify while a secret is being replaced. */
  REFRESH_SECRETS: z.string().min(32),
  /** Six digits are guessed in a second if the hashes leak without it. */
  OTP_PEPPER: z.string().min(32),

  ACCESS_TTL_SECONDS: seconds(15 * 60),
  ADMIN_ACCESS_TTL_SECONDS: seconds(5 * 60),
  REFRESH_TTL_SECONDS: seconds(30 * DAY),
  /** Longer than that: after a second rotation, the slower tab would look like a thief again. */
  ROTATE_AFTER_SECONDS: z.coerce.number().int().gt(CONCURRENT_TAB_SECONDS).default(DAY),

  ADMIN_EMAILS: csv().transform((emails) => [...new Set(emails.map((e) => e.toLowerCase()))]),
  /** The only site allowed to use the refresh cookie. */
  WEB_ORIGIN: z.url(),
  COOKIE_SECURE: z.stringbool().default(true),
  TRUSTED_PROXIES: csv(),
});

export type Config = z.output<typeof schema>;
export const readConfig = (env?: Record<string, string | undefined>): Config =>
  loadConfig(schema, env);

export const CONFIG = Symbol('config');
