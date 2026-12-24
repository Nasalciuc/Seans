import { readFileSync } from 'node:fs';
import { z } from 'zod';

type Env = Record<string, string | undefined>;

/**
 * Secrets are mounted as files: `NAME_FILE=/run/secrets/name` fills `NAME`.
 * An environment variable leaks through `docker inspect` and crash dumps; a file does not.
 *
 * Only names from the schema count. The environment is full of other people's `*_FILE`.
 */
function withSecretFiles(names: string[], env: Env): Env {
  const merged: Env = { ...env };
  for (const name of names) {
    const path = env[`${name}_FILE`];
    if (path) merged[name] ??= readFileSync(path, 'utf8').trim();
  }
  return merged;
}

/** Reads and checks the whole configuration once, at startup. A bad one stops the process. */
export function loadConfig<S extends z.ZodObject>(schema: S, env: Env = process.env): z.output<S> {
  const result = schema.safeParse(withSecretFiles(Object.keys(schema.shape), env));
  if (result.success) return result.data;
  // Names and reasons only: the bad value could be a secret.
  const problems = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
  throw new Error(`Invalid configuration\n${problems.join('\n')}`);
}

export const port = (fallback: number) =>
  z.coerce.number().int().min(1).max(65535).default(fallback);
export const seconds = (fallback: number) => z.coerce.number().int().positive().default(fallback);
export const csv = () =>
  z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    );

/** What every service needs. In production each container has its own port 9090. */
export const baseConfig = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  OPS_PORT: port(9090),
};
