import { Body, Controller, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Identity } from '@seans/common/grpc';
import { InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { FilmKind, FilmSort } from '@seans/contracts/catalog';
import type { FilmStats } from '@seans/contracts/rating';
import type { z } from 'zod';
import { Authenticated, CurrentUser } from '../access.js';
import {
  filmDetailsSchema,
  filmListSchema,
  filmPageSchema,
  genreListSchema,
  idParam,
  listFilmsQuery,
  localeQuery,
  pageQuery,
  programmeQuery,
  reviewBody,
  reviewPageSchema,
  searchQuery,
  slugParam,
  voteBody,
  voteSavedSchema,
} from '../api.js';
import { PublicCache } from '../caching.js';
import { Limited } from '../limits.js';
import { iso, required, toFilm, toFilmDetails, toReview } from '../mappers.js';
import { READ, Services } from '../services.js';

const SORT = { rating: FilmSort.RATING, year: FilmSort.YEAR, recent: FilmSort.RECENT };
const KIND = { film: FilmKind.FILM, series: FilmKind.SERIES };

/** A page can live without these; it must not wait for them. */
const OPTIONAL = { deadlineMs: 800 } as const;

@ApiTags('films')
@Controller()
export class FilmsController {
  constructor(
    private readonly services: Services,
    @InjectLogger() private readonly logger: Logger,
  ) {}

  @Get('films')
  @PublicCache(30)
  @ApiOkResponse({ standardSchema: filmPageSchema })
  async list(
    @Query({ schema: listFilmsQuery }) query: z.output<typeof listFilmsQuery>,
  ): Promise<z.output<typeof filmPageSchema>> {
    const { locale, genre, kind, upcoming, sort, limit, cursor } = query;
    const page = await this.services.catalog.listFilms(
      {
        locale,
        genre,
        kind: kind && KIND[kind],
        upcomingOnly: upcoming,
        sort: SORT[sort],
        limit,
        cursor,
      },
      READ,
    );
    return { films: page.films.map(toFilm), nextCursor: page.nextCursor || null };
  }

  /** What is released between two moments. */
  @Get('programme')
  @PublicCache(30)
  @ApiOkResponse({ standardSchema: filmListSchema })
  async programme(
    @Query({ schema: programmeQuery }) query: z.output<typeof programmeQuery>,
  ): Promise<z.output<typeof filmListSchema>> {
    const { locale, from, to } = query;
    const { films } = await this.services.catalog.getProgramme(
      { locale, from: new Date(from), to: new Date(to) },
      READ,
    );
    return { films: films.map(toFilm) };
  }

  @Get('search')
  @PublicCache(60)
  @Limited('search', 60, 60)
  @ApiOkResponse({ standardSchema: filmListSchema })
  async search(
    @Query({ schema: searchQuery }) { locale, q }: z.output<typeof searchQuery>,
  ): Promise<z.output<typeof filmListSchema>> {
    const { films } = await this.services.catalog.searchFilms(
      { locale, query: q, limit: 20 },
      READ,
    );
    return { films: films.map(toFilm) };
  }

  @Get('genres')
  @PublicCache(300)
  @ApiOkResponse({ standardSchema: genreListSchema })
  genres(
    @Query('locale', { schema: localeQuery }) locale: z.output<typeof localeQuery>,
  ): Promise<z.output<typeof genreListSchema>> {
    return this.services.catalog.listGenres({ locale }, READ);
  }

  @Get('films/:slug')
  @PublicCache(5)
  @ApiOkResponse({ standardSchema: filmDetailsSchema })
  async film(
    @Param('slug', { schema: slugParam }) slug: string,
    @Query('locale', { schema: localeQuery }) locale: z.output<typeof localeQuery>,
  ): Promise<z.output<typeof filmDetailsSchema>> {
    const answer = await this.services.catalog.getFilm({ locale, slug }, READ);
    const film = required(answer.film, 'the film');
    return toFilmDetails(film, await this.statsOf(required(film.film, 'the film').id));
  }

  @Get('films/:id/reviews')
  @PublicCache(5)
  @ApiOkResponse({ standardSchema: reviewPageSchema })
  async reviews(
    @Param('id', { schema: idParam }) filmId: string,
    @Query({ schema: pageQuery }) { limit, cursor }: z.output<typeof pageQuery>,
  ): Promise<z.output<typeof reviewPageSchema>> {
    const page = await this.services.rating.listReviews({ filmId, limit, cursor }, READ);
    const names = await this.namesOf(page.reviews.map((review) => review.authorId));
    return {
      reviews: page.reviews.map((review) => toReview(review, names.get(review.authorId))),
      nextCursor: page.nextCursor || null,
    };
  }

  @Put('films/:id/vote')
  @HttpCode(200)
  @Limited('vote', 60, 60)
  @Authenticated()
  @ApiOkResponse({ standardSchema: voteSavedSchema })
  async vote(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
    @Body({ schema: voteBody }) { value }: z.output<typeof voteBody>,
  ): Promise<z.output<typeof voteSavedSchema>> {
    const { countsAt } = await this.services.rating.putVote(
      { filmId, value },
      { identity, ...READ },
    );
    return { countsAt: iso(countsAt) };
  }

  @Delete('films/:id/vote')
  @HttpCode(204)
  @Limited('vote', 60, 60)
  @Authenticated()
  @ApiNoContentResponse()
  async deleteVote(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
  ): Promise<void> {
    await this.services.rating.deleteVote({ filmId }, { identity, ...READ });
  }

  @Put('films/:id/review')
  @HttpCode(204)
  @Limited('review', 10, 60)
  @Authenticated()
  @ApiNoContentResponse()
  async review(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
    @Body({ schema: reviewBody }) { body }: z.output<typeof reviewBody>,
  ): Promise<void> {
    await this.services.rating.putReview({ filmId, body }, { identity, ...READ });
  }

  @Delete('films/:id/review')
  @HttpCode(204)
  @Authenticated()
  @ApiNoContentResponse()
  async deleteReview(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
  ): Promise<void> {
    await this.services.rating.deleteReview({ filmId }, { identity, ...READ });
  }

  /** Without the rating service the page still opens, with the last rating the catalogue knows. */
  private async statsOf(filmId: string): Promise<FilmStats | undefined> {
    try {
      return (await this.services.rating.getFilmStats({ filmIds: [filmId] }, OPTIONAL)).stats[0];
    } catch (err) {
      this.logger.warn({ err }, 'film page without fresh ratings');
      return undefined;
    }
  }

  private async namesOf(accountIds: string[]): Promise<Map<string, string>> {
    if (accountIds.length === 0) return new Map();
    try {
      const { profiles } = await this.services.users.getProfiles({ accountIds }, OPTIONAL);
      return new Map(profiles.map((profile) => [profile.accountId, profile.displayName]));
    } catch (err) {
      this.logger.warn({ err }, 'reviews without names');
      return new Map();
    }
  }
}
