import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Put, Query } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Identity } from '@seans/common/grpc';
import type { Profile } from '@seans/contracts/users';
import type { z } from 'zod';
import { Authenticated, CurrentUser } from '../access.js';
import {
  filmListSchema,
  idParam,
  localeQuery,
  meSchema,
  myFilmStateSchema,
  sessionListSchema,
  updateMeBody,
} from '../api.js';
import { Limited } from '../limits.js';
import { required, toFilm } from '../mappers.js';
import { READ, Services } from '../services.js';

@ApiTags('me')
@Authenticated()
@Controller('me')
export class MeController {
  constructor(private readonly services: Services) {}

  @Get()
  @ApiOkResponse({ standardSchema: meSchema })
  async get(@CurrentUser() identity: Identity): Promise<z.output<typeof meSchema>> {
    const [account, { profile }] = await Promise.all([
      this.services.auth.getAccount({}, { identity, ...READ }),
      this.services.users.getMe({}, { identity, ...READ }),
    ]);
    return toMe(identity, account.email, required(profile, 'profile'));
  }

  @Patch()
  @Limited('update_me', 20, 600)
  @ApiOkResponse({ standardSchema: meSchema })
  async update(
    @CurrentUser() identity: Identity,
    @Body({ schema: updateMeBody }) body: z.output<typeof updateMeBody>,
  ): Promise<z.output<typeof meSchema>> {
    const [account, { profile }] = await Promise.all([
      this.services.auth.getAccount({}, { identity, ...READ }),
      this.services.users.updateMe(body, { identity }),
    ]);
    return toMe(identity, account.email, required(profile, 'profile'));
  }

  @Get('sessions')
  @ApiOkResponse({ standardSchema: sessionListSchema })
  async sessions(@CurrentUser() identity: Identity): Promise<z.output<typeof sessionListSchema>> {
    const { sessions } = await this.services.auth.listSessions({}, { identity, ...READ });
    return {
      sessions: sessions.map((session) => ({
        ...session,
        createdAt: required(session.createdAt, 'createdAt').toISOString(),
        lastSeenAt: required(session.lastSeenAt, 'lastSeenAt').toISOString(),
      })),
    };
  }

  /** "Log out everywhere", this device included. */
  @Delete('sessions')
  @HttpCode(204)
  @ApiNoContentResponse()
  async revokeAll(@CurrentUser() identity: Identity): Promise<void> {
    await this.services.auth.revokeAllSessions({}, { identity });
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiNoContentResponse()
  async revoke(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) sessionId: string,
  ): Promise<void> {
    await this.services.auth.revokeSession({ sessionId }, { identity });
  }

  /** The personal part of a film page. The rest of the page is the same for everyone. */
  @Get('films/:id')
  @ApiOkResponse({ standardSchema: myFilmStateSchema })
  async filmState(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
  ): Promise<z.output<typeof myFilmStateSchema>> {
    const state = await this.services.rating.getMyFilmState({ filmId }, { identity, ...READ });
    return {
      vote: state.vote ?? null,
      inWatchlist: state.inWatchlist,
      review: state.review
        ? {
            body: state.review.body,
            updatedAt: required(state.review.updatedAt, 'updatedAt').toISOString(),
          }
        : null,
    };
  }

  @Get('watchlist')
  @ApiOkResponse({ standardSchema: filmListSchema })
  async watchlist(
    @CurrentUser() identity: Identity,
    @Query('locale', { schema: localeQuery }) locale: z.output<typeof localeQuery>,
  ): Promise<z.output<typeof filmListSchema>> {
    const { filmIds: ids } = await this.services.rating.listWatchlist({}, { identity, ...READ });
    if (ids.length === 0) return { films: [] };
    const { films } = await this.services.catalog.getFilmsByIds({ locale, ids }, READ);
    const order = new Map(ids.map((id, index) => [id, index]));
    const position = (id: string) => order.get(id) ?? ids.length;
    return { films: films.map(toFilm).toSorted((a, b) => position(a.id) - position(b.id)) };
  }

  @Put('watchlist/:id')
  @HttpCode(204)
  @Limited('watchlist', 120, 60)
  @ApiNoContentResponse()
  async addToWatchlist(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
  ): Promise<void> {
    await this.services.rating.addToWatchlist({ filmId }, { identity, ...READ });
  }

  @Delete('watchlist/:id')
  @HttpCode(204)
  @ApiNoContentResponse()
  async removeFromWatchlist(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
  ): Promise<void> {
    await this.services.rating.removeFromWatchlist({ filmId }, { identity, ...READ });
  }
}

const toMe = (identity: Identity, email: string, profile: Profile): z.output<typeof meSchema> => ({
  id: identity.accountId,
  email,
  role: identity.role,
  displayName: profile.displayName,
  locale: profile.locale === 'ru' ? 'ru' : 'ro',
});
