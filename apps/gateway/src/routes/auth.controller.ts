import { Body, Controller, Headers, HttpCode, Inject, Ip, Post, Res } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { accountMark, setRefreshCookie } from '@seans/common/cookie';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';
import { loginSchema, otpSentSchema, sendOtpBody, verifyOtpBody } from '../api.js';
import { CONFIG, type Config } from '../config.js';
import { Limited } from '../limits.js';
import { required } from '../mappers.js';
import { Services } from '../services.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly services: Services,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Emails a one-time code. The answer is the same whether the address has an account or not. */
  @Post('otp')
  @HttpCode(200)
  @ApiOkResponse({ standardSchema: otpSentSchema })
  sendOtp(
    @Body({ schema: sendOtpBody }) body: z.output<typeof sendOtpBody>,
    @Ip() ip: string,
  ): Promise<z.output<typeof otpSentSchema>> {
    // The limits live in auth, next to the codes they protect.
    return this.services.auth.sendOtp({ ...body, ip });
  }

  /** Trades the code for an access token. The refresh token goes into a cookie scripts cannot read. */
  @Post('verify')
  @HttpCode(200)
  @Limited('verify', 60, 600)
  @ApiOkResponse({ standardSchema: loginSchema })
  async verifyOtp(
    @Body({ schema: verifyOtpBody }) body: z.output<typeof verifyOtpBody>,
    @Headers('user-agent') userAgent: string | undefined,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<z.output<typeof loginSchema>> {
    const session = await this.services.auth.verifyOtp({ ...body, userAgent: userAgent ?? '' });
    const refresh = {
      accountId: session.accountId,
      token: session.refreshToken,
      expiresAt: required(session.refreshExpiresAt, 'refreshExpiresAt'),
    };
    setRefreshCookie(reply, refresh, this.config.COOKIE_SECURE);
    return {
      accessToken: session.accessToken,
      expiresAt: required(session.accessExpiresAt, 'accessExpiresAt').toISOString(),
      account: accountMark(session.accountId),
      isNewAccount: session.isNewAccount,
    };
  }
}
