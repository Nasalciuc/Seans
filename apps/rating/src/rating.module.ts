import { type DynamicModule, Module } from '@nestjs/common';
import { grpcServerOptions } from '@seans/common/grpc';
import { InfraModule } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import type { ServiceOptions } from '@seans/common/service';
import { RatingServiceService } from '@seans/contracts/rating';
import { CONFIG, type Config } from './config.js';
import { FilmsService } from './films.service.js';
import { RatingController } from './rating.controller.js';
import { RatingsService } from './ratings.service.js';
import { ReviewsRepository } from './reviews.repository.js';
import * as schema from './schema.js';
import { VotesRepository } from './votes.repository.js';

@Module({})
export class RatingModule {
  static register(config: Config, logger: Logger): DynamicModule {
    return {
      module: RatingModule,
      imports: [
        InfraModule.register({
          name: 'rating',
          logger,
          database: { url: config.DATABASE_URL, schema },
          rabbitmqUrl: config.RABBITMQ_URL,
        }),
      ],
      controllers: [RatingController],
      providers: [
        { provide: CONFIG, useValue: config },
        FilmsService,
        RatingsService,
        ReviewsRepository,
        VotesRepository,
      ],
    };
  }
}

export const serviceOptions = (config: Config, logger: Logger): ServiceOptions => ({
  module: RatingModule.register(config, logger),
  logger,
  grpc: grpcServerOptions({
    package: 'seans.rating.v1',
    services: { RatingService: RatingServiceService },
    port: config.GRPC_PORT,
  }),
});
