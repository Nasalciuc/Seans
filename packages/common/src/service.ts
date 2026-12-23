import type { DynamicModule, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { GrpcOptions } from '@nestjs/microservices';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { configureHttp, createFastifyAdapter } from './http.js';
import { type Logger, NestLogger } from './logger.js';
import { startOpsServer } from './ops.js';

export interface ServiceOptions {
  module: DynamicModule;
  logger: Logger;
  grpc?: GrpcOptions;
  http?: {
    port: number;
    trustedProxies: string[];
    /** Runs after the common setup, before the first request. */
    configure?: (app: NestFastifyApplication) => void;
  };
}

/** Builds the service and starts listening. Tests stop here. */
export async function createService(options: ServiceOptions): Promise<INestApplicationContext> {
  const { module, logger, grpc, http } = options;
  const nestOptions = { logger: new NestLogger(logger) };

  if (http) {
    const adapter = createFastifyAdapter(http.trustedProxies);
    const app = await NestFactory.create<NestFastifyApplication>(module, adapter, nestOptions);
    await configureHttp(app, logger);
    http.configure?.(app);
    if (grpc) app.connectMicroservice(grpc);
    await app.startAllMicroservices();
    await app.listen(http.port, '0.0.0.0');
    return app;
  }
  if (grpc) {
    const app = await NestFactory.createMicroservice(module, { ...grpc, ...nestOptions });
    await app.listen();
    return app;
  }
  return NestFactory.createApplicationContext(module, nestOptions);
}

/** How long a stopping instance keeps answering, so that nobody still sends it work. */
const DRAIN_MS = 3000;
const FORCE_EXIT_MS = 15_000;

/**
 * The part that is the same in every process: health, metrics, and a clean stop. On SIGTERM
 * the instance first reports "not ready", then finishes what it has, then exits.
 */
export async function runService(
  options: ServiceOptions & { name: string; opsPort: number },
): Promise<void> {
  const { name, opsPort, logger } = options;
  let state: 'starting' | 'running' | 'stopping' = 'starting';
  const ops = startOpsServer({ port: opsPort, isReady: () => state === 'running', logger });

  process.on('unhandledRejection', (err) => {
    logger.fatal({ err }, 'unhandled rejection');
    process.exit(1);
  });

  const app = await createService(options);
  state = 'running';
  logger.info({ http: options.http?.port, ops: opsPort }, `${name} started`);

  const stop = async (signal: string) => {
    if (state === 'stopping') return;
    state = 'stopping';
    logger.info({ signal }, `${name} stopping`);
    // Whatever hangs must not keep the container alive forever.
    setTimeout(() => process.exit(1), FORCE_EXIT_MS).unref();
    if (process.env.NODE_ENV === 'production') {
      await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
    }
    await app.close();
    ops.close();
    logger.info(`${name} stopped`);
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
