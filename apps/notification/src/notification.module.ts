import { type DynamicModule, Module } from '@nestjs/common';
import { InfraModule } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import type { ServiceOptions } from '@seans/common/service';
import { CONFIG, type Config } from './config.js';
import { Mailer } from './mailer.js';
import { NotificationService } from './notification.service.js';
import * as schema from './schema.js';

@Module({})
export class NotificationModule {
  static register(config: Config, logger: Logger): DynamicModule {
    return {
      module: NotificationModule,
      imports: [
        InfraModule.register({
          name: 'notification',
          logger,
          database: { url: config.DATABASE_URL, schema },
          rabbitmqUrl: config.RABBITMQ_URL,
        }),
      ],
      providers: [{ provide: CONFIG, useValue: config }, Mailer, NotificationService],
    };
  }
}

export const serviceOptions = (config: Config, logger: Logger): ServiceOptions => ({
  module: NotificationModule.register(config, logger),
  logger,
});
