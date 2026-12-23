import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { type CachePolicy, ReadThroughCache } from '@seans/common/cache';
import type { Database } from '@seans/common/db';
import { DomainError, notFound } from '@seans/common/errors';
import { EventBus } from '@seans/common/events';
import { InjectDb, InjectLogger, InjectRedisCache } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { OutboxRelay } from '@seans/common/outbox';
import { Periodic } from '@seans/common/periodic';
import type { Redis } from '@seans/common/redis';
import { type FilmInput, FilmsRepository, type Locale } from './films.repository.js';
import { MetadataProvider } from './metadata.js';

const FILM: CachePolicy = { ttlSeconds: 300, missingTtlSeconds: 60, staleSeconds: 3600 };
const LIST: CachePolicy = { ttlSeconds: 60, staleSeconds: 3600 };
const HOUR_MS = 60 * 60 * 1000;

@Injectable()
export class FilmsService implements OnModuleInit, OnApplicationShutdown {
  private readonly cache: ReadThroughCache;
  private readonly relay: OutboxRelay;
  private readonly cleanup: Periodic;

  constructor(
    private readonly films: FilmsRepository,
    private readonly metadata: MetadataProvider,
    private readonly bus: EventBus,
    @InjectDb() db: Database,
    @InjectRedisCache() redis: Redis,
    @InjectLogger() private readonly logger: Logger,
  ) {
    this.cache = new ReadThroughCache(redis, 'catalog', logger);
    this.relay = new OutboxRelay(db, bus, logger);
    this.cleanup = new Periodic('old-events', HOUR_MS, () => this.relay.deleteOld(), logger);
  }

  async onModuleInit(): Promise<void> {
    await this.bus.subscribe({
      'rating.film.updated': ({ data, occurredAt }) =>
        this.films.saveRating({ ...data, ratedAt: new Date(occurredAt) }),
    });
    this.relay.start();
    this.cleanup.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.relay.stop(), this.cleanup.stop()]);
  }

  /** Only the first page is cached: the others are rare, cheap, and anyone can invent a cursor. */
  list(options: Parameters<FilmsRepository['list']>[0]) {
    if (options.cursor) return this.films.list(options);
    const { locale, genre = '', kind = '', upcomingOnly, sort, limit } = options;
    const key = `list:${[locale, sort, genre, kind, upcomingOnly, limit].join(':')}`;
    return this.cache.get(key, LIST, () => this.films.list(options)).then(reviveList);
  }

  async film(locale: Locale, slug: string) {
    const film = await this.cache.get(filmKey(locale, slug), FILM, () =>
      this.films.bySlug(locale, slug),
    );
    if (!film) throw notFound('film_not_found');
    return revive(film);
  }

  genres(locale: Locale) {
    return this.cache.get(genresKey(locale), LIST, () => this.films.genres(locale));
  }

  async upsert(input: FilmInput): Promise<string> {
    const filmId = await this.films.upsert(input);
    await this.forget(input.slug);
    return filmId;
  }

  async publish(filmId: string, releaseAt: Date | undefined): Promise<void> {
    const slug = await this.films.publish(filmId, releaseAt);
    if (!slug) throw notFound('film_not_found');
    await this.forget(slug);
  }

  /** One film that fails does not stop the others. */
  async import(tmdbIds: number[]) {
    const results: { tmdbId: number; filmId?: string; error?: string }[] = [];
    for (const tmdbId of tmdbIds) {
      try {
        results.push({ tmdbId, filmId: await this.upsert(await this.metadata.film(tmdbId)) });
      } catch (error) {
        if (!(error instanceof DomainError)) this.logger.error({ err: error, tmdbId }, 'import');
        const reason = error instanceof DomainError ? error.reason : 'internal';
        results.push({ tmdbId, error: reason });
      }
    }
    return results;
  }

  /** The film itself, and the genres: they say how many films each of them has. */
  private forget(slug: string): Promise<void> {
    const keys = LOCALES.flatMap((locale) => [filmKey(locale, slug), genresKey(locale)]);
    return this.cache.forget(...keys);
  }
}

const LOCALES: Locale[] = ['ro', 'ru'];
const filmKey = (locale: Locale, slug: string) => `film:${locale}:${slug}`;
const genresKey = (locale: Locale) => `genres:${locale}`;

/** JSON has no dates: what comes back from the cache gets them again. */
const revive = <T extends { releaseAt: Date | null }>(film: T): T => ({
  ...film,
  releaseAt: film.releaseAt && new Date(film.releaseAt),
});
const reviveList = <T extends { films: { releaseAt: Date | null }[] }>(page: T): T => ({
  ...page,
  films: page.films.map(revive),
});
