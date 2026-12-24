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
const LISTS = 'lists';
const LIST: CachePolicy = { ttlSeconds: 60, staleSeconds: 3600, group: LISTS };
const HOUR_MS = 60 * 60 * 1000;
/** The gateway waits 15 seconds for 20 films, and TMDB may take 5 for each. */
const IMPORTS_AT_ONCE = 10;

export interface Imported {
  tmdbId: number;
  filmId?: string;
  error?: string;
}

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
      'rating.film.updated': async ({ data }) => {
        const slug = await this.films.saveRating(data);
        // Not the lists. While people vote, a rating comes every few seconds, and a list may be a
        // minute behind.
        if (slug) await this.cache.forget(...filmKeys(slug));
      },
    });
    this.relay.start();
    this.cleanup.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.relay.stop(), this.cleanup.stop()]);
  }

  /** Only the first page is cached: the others are rare, cheap, and anyone can invent a cursor. */
  async list(options: Parameters<FilmsRepository['list']>[0]) {
    if (options.cursor) return this.films.list(options);
    const { locale, genre = '', kind = '', upcomingOnly, sort, limit } = options;
    const key = `list:${[locale, sort, genre, kind, upcomingOnly, limit].join(':')}`;
    const page = await this.cache.get(key, LIST, () => this.films.list(options));
    const films = page.films.map(revive);
    // The copy can be from before the last premiere.
    const isAhead = ({ releaseAt }: { releaseAt: Date | null }) => Number(releaseAt) > Date.now();
    return { ...page, films: upcomingOnly ? films.filter(isAhead) : films };
  }

  async film(locale: Locale, slug: string) {
    const film = await this.cache.get(filmKey(locale, slug), FILM, () =>
      this.films.bySlug(locale, slug),
    );
    if (!film) throw notFound('film_not_found');
    return revive(film);
  }

  genres(locale: Locale) {
    return this.cache.get(`genres:${locale}`, LIST, () => this.films.genres(locale));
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

  async import(tmdbIds: number[]): Promise<Imported[]> {
    const results: Imported[] = [];
    for (let i = 0; i < tmdbIds.length; i += IMPORTS_AT_ONCE) {
      const group = tmdbIds.slice(i, i + IMPORTS_AT_ONCE);
      results.push(...(await Promise.all(group.map((tmdbId) => this.importOne(tmdbId)))));
    }
    return results;
  }

  /** One film that fails does not stop the others. */
  private async importOne(tmdbId: number): Promise<Imported> {
    try {
      const film = await this.metadata.film(tmdbId);
      // When a film gets another title there, it keeps its address here.
      const slug = (await this.films.slugOf(tmdbId)) ?? film.slug;
      return { tmdbId, filmId: await this.upsert({ ...film, slug }) };
    } catch (error) {
      if (error instanceof DomainError) return { tmdbId, error: error.reason };
      this.logger.error({ err: error, tmdbId }, 'import');
      return { tmdbId, error: 'internal' };
    }
  }

  /** The film and every list, the genres among them: they say how many films each one has. */
  private forget(slug: string): Promise<void> {
    return this.cache.forget(LISTS, ...filmKeys(slug));
  }
}

const filmKey = (locale: Locale, slug: string) => `film:${locale}:${slug}`;
const filmKeys = (slug: string) => [filmKey('ro', slug), filmKey('ru', slug)];

/** The cache keeps text, so dates have to be made again. */
const revive = <T extends { releaseAt: string | null }>(film: T) => ({
  ...film,
  releaseAt: film.releaseAt === null ? null : new Date(film.releaseAt),
});
