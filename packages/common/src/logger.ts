import type { LoggerService } from '@nestjs/common';
import { type DestinationStream, type LogFn, pino, stdTimeFunctions } from 'pino';
import { currentContext } from './context.js';
import { redact } from './redact.js';

interface Log {
  (entry: object, message?: string): void;
  (message: string): void;
}

/**
 * Entries and nothing else. Pino can also make child loggers and fill in the gaps of a message,
 * but what those repeat or fill in would not go through `redact`. The request id comes from the
 * context anyway.
 */
export type Logger = Record<'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal', Log>;

export interface LoggerOptions {
  service: string;
  level: string;
  pretty?: boolean;
}

/** Whatever is logged goes through `redact` first. The output is standard, except in tests. */
export function createLogger(
  { service, level, pretty = false }: LoggerOptions,
  output?: DestinationStream,
): Logger {
  const options = {
    level,
    base: { service },
    timestamp: stdTimeFunctions.isoTime,
    formatters: {
      level: (label: string) => ({ level: label }),
      log: (entry: object) => redact(entry) as Record<string, unknown>,
    },
    // Errors are already described by then.
    serializers: { err: (err: unknown) => err },
    hooks: {
      // An entry without words of its own would borrow those of the error, as they are.
      logMethod(this: pino.Logger, args: Parameters<LogFn>, write: LogFn) {
        const [entry, message = ''] = args;
        write.apply(this, typeof entry === 'object' ? [entry, message] : args);
      },
    },
    mixin: () => ({ ...currentContext() }),
    ...(pretty && {
      transport: { target: 'pino-pretty', options: { ignore: 'pid,hostname', singleLine: true } },
    }),
  };
  return output ? pino(options, output) : pino(options);
}

/** Lets NestJS write its own messages through the same logger. */
export class NestLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  // Nest announces every mapped route and module; that is noise outside development.
  log(message: unknown, context?: string) {
    this.logger.debug({ context }, String(message));
  }
  debug(message: unknown, context?: string) {
    this.logger.debug({ context }, String(message));
  }
  verbose(message: unknown, context?: string) {
    this.logger.trace({ context }, String(message));
  }
  warn(message: unknown, context?: string) {
    this.logger.warn({ context }, String(message));
  }
  /** Its own failures at startup arrive as an error, with everything the message quotes. */
  error(message: unknown, stack?: string, context?: string) {
    if (message instanceof Error) this.logger.error({ context, err: message }, 'NestJS failed');
    else this.logger.error({ context, stack }, String(message));
  }
}
