import { baseConfig, loadConfig, port } from '@seans/common/config';
import { z } from 'zod';

const schema = z.object({
  ...baseConfig,
  GRPC_PORT: port(50052),
  DATABASE_URL: z.string().min(1),
});

export type Config = z.output<typeof schema>;
export const readConfig = (env?: Record<string, string | undefined>): Config =>
  loadConfig(schema, env);
