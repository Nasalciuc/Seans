import { baseConfig, loadConfig, port } from '@seans/common/config';
import { z } from 'zod';

const schema = z.object({
  ...baseConfig,
  GRPC_PORT: port(50054),
  DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  CATALOG_URL: z.string().min(1),
  /**
   * How old an account must be before its votes count. Accounts are cheap, so a top could be
   * bought with a hundred of them; an hour of waiting makes that slower and easier to notice.
   */
  NEW_ACCOUNT_DELAY_SECONDS: z.coerce.number().int().min(0).default(3600),
});

export type Config = z.output<typeof schema>;
export const readConfig = (env?: Record<string, string | undefined>): Config =>
  loadConfig(schema, env);

export const CONFIG = Symbol('config');
