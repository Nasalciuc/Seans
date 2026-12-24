import { type DynamicModule, Module } from '@nestjs/common';
import { grpcServerOptions } from '@seans/common/grpc';
import { InfraModule } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import type { ServiceOptions } from '@seans/common/service';
import { CatalogServiceService } from '@seans/contracts/catalog';
import { CatalogController } from './catalog.controller.js';
import { CONFIG, type Config } from './config.js';
import { FilmsRepository } from './films.repository.js';
import { FilmsService } from './films.service.js';
import { MetadataProvider, TmdbProvider } from './metadata.js';
import * as schema from './schema.js';

@Module({})
export class CatalogModule {
  static register(config: Config, logger: Logger): DynamicModule {
    return {
      module: CatalogModule,
      imports: [
        InfraModule.register({
          name: 'catalog',
          logger,
          database: { url: config.DATABASE_URL, schema },
          redisCacheUrl: config.REDIS_CACHE_URL,
          rabbitmqUrl: config.RABBITMQ_URL,
        }),
      ],
      controllers: [CatalogController],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: MetadataProvider, useClass: TmdbProvider },
        FilmsRepository,
        FilmsService,
      ],
    };
  }
}

export const serviceOptions = (config: Config, logger: Logger): ServiceOptions => ({
  module: CatalogModule.register(config, logger),
  logger,
  grpc: grpcServerOptions({
    package: 'seans.catalog.v1',
    services: { CatalogService: CatalogServiceService },
    port: config.GRPC_PORT,
  }),
});
