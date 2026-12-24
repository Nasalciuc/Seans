import { baseConfig, loadConfig } from '@seans/common/config';
import { z } from 'zod';

const schema = z.object({
  ...baseConfig,
  DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  SMTP_URL: z.string().min(1),
  MAIL_FROM: z.string().min(1),
});

export type Config = z.output<typeof schema>;
export const readConfig = (env?: Record<string, string | undefined>): Config =>
  loadConfig(schema, env);

export const CONFIG = Symbol('config');
