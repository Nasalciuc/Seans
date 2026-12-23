import { type DynamicModule, Module } from '@nestjs/common';
import { grpcServerOptions } from '@seans/common/grpc';
import { InfraModule } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import type { ServiceOptions } from '@seans/common/service';
import { UsersServiceService } from '@seans/contracts/users';
import type { Config } from './config.js';
import * as schema from './schema.js';
import { UsersController } from './users.controller.js';

@Module({})
export class UsersModule {
  static register(config: Config, logger: Logger): DynamicModule {
    const database = { url: config.DATABASE_URL, schema };
    return {
      module: UsersModule,
      imports: [InfraModule.register({ name: 'users', logger, database })],
      controllers: [UsersController],
    };
  }
}

export const serviceOptions = (config: Config, logger: Logger): ServiceOptions => ({
  module: UsersModule.register(config, logger),
  logger,
  grpc: grpcServerOptions({
    package: 'seans.users.v1',
    services: { UsersService: UsersServiceService },
    port: config.GRPC_PORT,
  }),
});
