import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { createGrpcClient, type GrpcClient } from '@seans/common/grpc';
import { AuthServiceService } from '@seans/contracts/auth';
import { CatalogServiceService } from '@seans/contracts/catalog';
import { RatingServiceService } from '@seans/contracts/rating';
import { UsersServiceService } from '@seans/contracts/users';
import { CONFIG, type Config } from './config.js';

/** Everything behind the gateway. */
@Injectable()
export class Services implements OnApplicationShutdown {
  readonly auth: GrpcClient<typeof AuthServiceService>;
  readonly users: GrpcClient<typeof UsersServiceService>;
  readonly catalog: GrpcClient<typeof CatalogServiceService>;
  readonly rating: GrpcClient<typeof RatingServiceService>;

  constructor(@Inject(CONFIG) config: Config) {
    this.auth = createGrpcClient(AuthServiceService, config.AUTH_URL);
    this.users = createGrpcClient(UsersServiceService, config.USERS_URL);
    this.catalog = createGrpcClient(CatalogServiceService, config.CATALOG_URL);
    this.rating = createGrpcClient(RatingServiceService, config.RATING_URL);
  }

  onApplicationShutdown(): void {
    for (const client of [this.auth, this.users, this.catalog, this.rating]) client.close();
  }
}

/**
 * Reads may be tried twice. This is the only place that retries: if every layer did, one
 * failure would turn into eight requests.
 */
export const READ = { retry: true } as const;
