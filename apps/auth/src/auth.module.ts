import { type DynamicModule, Module } from '@nestjs/common';
import { grpcServerOptions } from '@seans/common/grpc';
import { InfraModule } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import type { ServiceOptions } from '@seans/common/service';
import { AuthServiceService } from '@seans/contracts/auth';
import { AuthController } from './auth.controller.js';
import { CONFIG, type Config } from './config.js';
import { OtpService } from './otp.service.js';
import { RefreshController } from './refresh.controller.js';
import * as schema from './schema.js';
import { SessionService } from './session.service.js';
import { SessionGuard } from './session-guard.js';

@Module({})
export class AuthModule {
  static register(config: Config, logger: Logger): DynamicModule {
    return {
      module: AuthModule,
      imports: [
        InfraModule.register({
          name: 'auth',
          logger,
          database: { url: config.DATABASE_URL, schema },
          redisStateUrl: config.REDIS_STATE_URL,
          rabbitmqUrl: config.RABBITMQ_URL,
        }),
      ],
      controllers: [AuthController, RefreshController],
      providers: [{ provide: CONFIG, useValue: config }, OtpService, SessionGuard, SessionService],
    };
  }
}

export const serviceOptions = (config: Config, logger: Logger): ServiceOptions => ({
  module: AuthModule.register(config, logger),
  logger,
  http: { port: config.HTTP_PORT, trustedProxies: config.TRUSTED_PROXIES },
  grpc: grpcServerOptions({
    package: 'seans.auth.v1',
    services: { AuthService: AuthServiceService },
    port: config.GRPC_PORT,
  }),
});
