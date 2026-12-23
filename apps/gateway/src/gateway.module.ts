import { type DynamicModule, Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { SwaggerModule } from '@nestjs/swagger';
import { invalid } from '@seans/common/errors';
import { InfraModule } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import type { ServiceOptions } from '@seans/common/service';
import { AccessTokenVerifier } from '@seans/common/tokens';
import { CONFIG, type Config } from './config.js';
import { API_PREFIX, describeApi } from './document.js';
import { AdminController } from './routes/admin.controller.js';
import { AuthController } from './routes/auth.controller.js';
import { FilmsController } from './routes/films.controller.js';
import { MeController } from './routes/me.controller.js';
import { Services } from './services.js';

@Module({})
export class GatewayModule {
  static register(config: Config, logger: Logger): DynamicModule {
    return {
      module: GatewayModule,
      imports: [
        InfraModule.register({ name: 'gateway', logger, redisStateUrl: config.REDIS_STATE_URL }),
      ],
      controllers: [AuthController, MeController, FilmsController, AdminController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: APP_PIPE, useValue: validationPipe },
        {
          provide: AccessTokenVerifier,
          useFactory: () => new AccessTokenVerifier(config.ACCESS_PUBLIC_KEYS),
        },
        Services,
      ],
    };
  }
}

/** The first problem is enough: the form shows one message per field anyway. */
const validationPipe = new StandardSchemaValidationPipe({
  exceptionFactory: ([issue]) => {
    const path = issue?.path ?? [];
    const field = path.map((part) => (typeof part === 'object' ? part.key : part)).join('.');
    return invalid('invalid_request', { field, message: issue?.message ?? '' });
  },
});

export const serviceOptions = (config: Config, logger: Logger): ServiceOptions => ({
  module: GatewayModule.register(config, logger),
  logger,
  http: {
    port: config.HTTP_PORT,
    trustedProxies: config.TRUSTED_PROXIES,
    configure: (app) => {
      app.setGlobalPrefix(API_PREFIX);
      if (config.API_DOCS) SwaggerModule.setup('api/docs', app, () => describeApi(app));
    },
  },
});
