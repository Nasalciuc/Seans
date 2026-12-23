import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { DomainError, notFound } from '@seans/common/errors';
import { EventBus } from '@seans/common/events';
import { createGrpcClient, type GrpcClient } from '@seans/common/grpc';
import { InjectDb } from '@seans/common/infra';
import { CatalogServiceService } from '@seans/contracts/catalog';
import { eq, lt } from 'drizzle-orm';
import { CONFIG, type Config } from './config.js';
import { films } from './schema.js';

interface KnownFilm {
  releaseAt: Date | null;
}

/**
 * What this service knows about films: that they exist, and when they come out.
 *
 * The catalogue announces every film it publishes and every release it moves. A film it has not
 * announced to us yet is asked about, once. So people go on voting while the catalogue is down,
 * and a release that was put off does not open on the old date.
 */
@Injectable()
export class FilmsService implements OnModuleInit, OnApplicationShutdown {
  private readonly catalog: GrpcClient<typeof CatalogServiceService>;

  constructor(
    @InjectDb() private readonly db: Database,
    @Inject(CONFIG) config: Config,
    private readonly bus: EventBus,
  ) {
    this.catalog = createGrpcClient(CatalogServiceService, config.CATALOG_URL);
  }

  async onModuleInit(): Promise<void> {
    await this.bus.subscribe({
      'catalog.film.published': ({ data }) => this.learn(data.filmId, data.releaseAt, data.version),
    });
  }

  onApplicationShutdown(): void {
    this.catalog.close();
  }

  async mustExist(filmId: string): Promise<void> {
    await this.find(filmId);
  }

  /** Nobody can have an opinion about a film that has not been shown. */
  async mustBeOut(filmId: string): Promise<void> {
    const { releaseAt } = await this.find(filmId);
    if (releaseAt && releaseAt > new Date()) {
      throw new DomainError('FAILED_PRECONDITION', 'film_not_released', {
        releaseAt: releaseAt.toISOString(),
      });
    }
  }

  /** Read every time: another instance may have been the one that heard about a new date. */
  private async find(filmId: string): Promise<KnownFilm> {
    const known = await this.known(filmId);
    if (known) return known;
    const { films } = await this.catalog.getFilmsByIds({ locale: 'ro', ids: [filmId] });
    for (const { releaseAt, releaseVersion } of films) {
      await this.learn(filmId, releaseAt, releaseVersion);
    }
    // An announcement can have come in the meantime, also when the answer was "no such film".
    const told = await this.known(filmId);
    if (!told) throw notFound('film_not_found');
    return told;
  }

  private async known(filmId: string): Promise<KnownFilm | undefined> {
    const [film] = await this.db
      .select({ releaseAt: films.releaseAt })
      .from(films)
      .where(eq(films.filmId, filmId));
    return film;
  }

  /** From an announcement or from an answer: only what is newer replaces what we know. */
  private async learn(filmId: string, releaseAt: Date | undefined, version: number): Promise<void> {
    const film = { releaseAt: releaseAt ?? null, version };
    await this.db
      .insert(films)
      .values({ filmId, ...film })
      .onConflictDoUpdate({
        target: films.filmId,
        set: film,
        setWhere: lt(films.version, version),
      });
  }
}
