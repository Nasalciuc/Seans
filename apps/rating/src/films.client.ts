import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { DomainError, notFound } from '@seans/common/errors';
import { createGrpcClient, type GrpcClient } from '@seans/common/grpc';
import { CatalogServiceService } from '@seans/contracts/catalog';
import { CONFIG, type Config } from './config.js';

const REMEMBER_MS = 10 * 60 * 1000;
const MAX_REMEMBERED = 10_000;

interface KnownFilm {
  releaseAt: Date | undefined;
  askAgainAt: number;
}

/**
 * What the catalogue knows about a film: whether it exists and when it comes out. The answer
 * is remembered, so on the night of a release a thousand votes cost one question, and voting
 * goes on if the catalogue is down.
 */
@Injectable()
export class FilmsClient implements OnApplicationShutdown {
  private readonly catalog: GrpcClient<typeof CatalogServiceService>;
  private readonly known = new Map<string, KnownFilm>();

  constructor(@Inject(CONFIG) config: Config) {
    this.catalog = createGrpcClient(CatalogServiceService, config.CATALOG_URL);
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

  private async find(filmId: string): Promise<KnownFilm> {
    const known = this.known.get(filmId);
    if (known && known.askAgainAt > Date.now()) return known;
    const { films } = await this.catalog.getFilmsByIds({ locale: 'ro', ids: [filmId] });
    const [film] = films;
    if (!film) throw notFound('film_not_found');
    // A Map keeps insertion order: the first key is the oldest.
    if (this.known.size >= MAX_REMEMBERED) this.known.delete(this.known.keys().next().value ?? '');
    const found = { releaseAt: film.releaseAt, askAgainAt: Date.now() + REMEMBER_MS };
    this.known.set(filmId, found);
    return found;
  }
}
