import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Identity } from '@seans/common/grpc';
import { InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import type { z } from 'zod';
import { AdminOnly, CurrentUser } from '../access.js';
import { idParam, importBody, importResultSchema, publishBody } from '../api.js';
import { Services } from '../services.js';

@ApiTags('admin')
@AdminOnly()
@Controller('admin/films')
export class AdminController {
  constructor(
    private readonly services: Services,
    @InjectLogger() private readonly logger: Logger,
  ) {}

  /** Brings titles, texts and credits from TMDB. Importing a film again updates it. */
  @Post('import')
  @HttpCode(200)
  @ApiOkResponse({ standardSchema: importResultSchema })
  async import(
    @CurrentUser() identity: Identity,
    @Body({ schema: importBody }) { tmdbIds }: z.output<typeof importBody>,
  ): Promise<z.output<typeof importResultSchema>> {
    this.logger.info({ audit: 'films.import', admin: identity.accountId, tmdbIds }, 'admin action');
    const { results } = await this.services.catalog.importFromTmdb(
      { tmdbIds },
      { identity, deadlineMs: 15_000 },
    );
    return {
      results: results.map(({ tmdbId, filmId, error }) => ({
        tmdbId,
        filmId: filmId ?? null,
        error: error ?? null,
      })),
    };
  }

  /** Puts the film on the site, with an optional release moment. */
  @Post(':id/publish')
  @HttpCode(204)
  @ApiNoContentResponse()
  async publish(
    @CurrentUser() identity: Identity,
    @Param('id', { schema: idParam }) filmId: string,
    @Body({ schema: publishBody }) { releaseAt }: z.output<typeof publishBody>,
  ): Promise<void> {
    this.logger.info(
      { audit: 'films.publish', admin: identity.accountId, filmId, releaseAt },
      'admin action',
    );
    await this.services.catalog.publishFilm(
      { filmId, releaseAt: releaseAt ? new Date(releaseAt) : undefined },
      { identity },
    );
  }
}
