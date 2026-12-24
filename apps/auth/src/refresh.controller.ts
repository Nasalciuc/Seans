import { Controller, Delete, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import {
  accountMark,
  clearRefreshCookie,
  readRefreshCookie,
  setRefreshCookie,
} from '@seans/common/cookie';
import { DomainError, forbidden } from '@seans/common/errors';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CONFIG, type Config } from './config.js';
import { SessionService } from './session.service.js';

/**
 * The one public endpoint of this service. It is reached straight from the edge, not through
 * the gateway: when a million people come back at once, this is the first door they knock on.
 */
@Controller('auth/refresh')
export class RefreshController {
  constructor(
    private readonly sessions: SessionService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Post()
  @HttpCode(200)
  async refresh(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ accessToken: string; expiresAt: string; account: string }> {
    this.onlyFromOurSite(request);
    try {
      const session = await this.sessions.refresh(readRefreshCookie(request));
      const { accountId, access, refresh } = session;
      if (refresh) setRefreshCookie(reply, { accountId, ...refresh }, this.config.COOKIE_SECURE);
      return {
        accessToken: access.token,
        expiresAt: access.expiresAt.toISOString(),
        account: accountMark(accountId),
      };
    } catch (error) {
      const loggedOut = error instanceof DomainError && error.code === 'UNAUTHENTICATED';
      if (loggedOut) clearRefreshCookie(reply, this.config.COOKIE_SECURE);
      throw error;
    }
  }

  /** Logout. It lives here because this is the only path the cookie travels to. */
  @Delete()
  @HttpCode(204)
  async logout(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    this.onlyFromOurSite(request);
    await this.sessions.logout(readRefreshCookie(request));
    // Only now. If closing failed, the browser still needs the cookie to try again.
    clearRefreshCookie(reply, this.config.COOKIE_SECURE);
  }

  /** The cookie is attached by the browser, whoever asks. The Origin header says who asked. */
  private onlyFromOurSite(request: FastifyRequest): void {
    const { origin } = request.headers;
    if (origin !== undefined && origin !== this.config.WEB_ORIGIN) throw forbidden('wrong_origin');
  }
}
