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
      'catalog.film.published': ({ data, occurredAt }) =>
        this.learn(data.filmId, data.releaseAt ?? null, occurredAt),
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
    return (await this.known(filmId)) ?? (await this.ask(filmId));
  }

  private async known(filmId: string): Promise<KnownFilm | undefined> {
    const [film] = await this.db
      .select({ releaseAt: films.releaseAt })
      .from(films)
      .where(eq(films.filmId, filmId));
    return film;
  }

  private async ask(filmId: string): Promise<KnownFilm> {
    const answer = await this.catalog.getFilmsByIds({ locale: 'ro', ids: [filmId] });
    const [film] = answer.films;
    if (film) {
      const releaseAt = film.releaseAt ?? null;
      await this.db.insert(films).values({ filmId, releaseAt }).onConflictDoNothing();
    }
    // An announcement that came in the meantime knows better, also when the answer was "no".
    const known = await this.known(filmId);
    if (!known) throw notFound('film_not_found');
    return known;
  }

  /** Announcements can come twice or out of order: only a newer one replaces what we know. */
  private async learn(filmId: string, releaseAt: Date | null, announcedAt: string): Promise<void> {
    await this.db
      .insert(films)
      .values({ filmId, releaseAt, announcedAt })
      .onConflictDoUpdate({
        target: films.filmId,
        set: { releaseAt, announcedAt },
        setWhere: lt(films.announcedAt, announcedAt),
      });
  }
}
