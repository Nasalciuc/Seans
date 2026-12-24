import { type GrpcHandlers, type Metadata, parse, requireIdentity } from '@seans/common/grpc';
import { GrpcController } from '@seans/common/grpc-server';
import {
  AuthServiceService,
  type GetAccountRequest,
  type ListSessionsRequest,
  type RevokeAllSessionsRequest,
  type RevokeSessionRequest,
  type SendOtpRequest,
  type VerifyOtpRequest,
} from '@seans/contracts/auth';
import { z } from 'zod';
import { CODE_TTL_SECONDS, OtpService, RESEND_AFTER_SECONDS } from './otp.service.js';
import { SessionService } from './session.service.js';

const sendOtpSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  locale: z.enum(['ro', 'ru']).catch('ro'),
  ip: z.string().min(1),
});

const verifyOtpSchema = z.object({
  challengeId: z.string().regex(/^[\w-]{24}$/),
  code: z.string().regex(/^\d{6}$/),
  userAgent: z.string().transform((value) => value.slice(0, 256)),
});

@GrpcController('AuthService', AuthServiceService)
export class AuthController implements GrpcHandlers<typeof AuthServiceService> {
  constructor(
    private readonly otp: OtpService,
    private readonly sessions: SessionService,
  ) {}

  async sendOtp(request: SendOtpRequest) {
    const challengeId = await this.otp.send(parse(sendOtpSchema, request));
    return {
      challengeId,
      expiresInSeconds: CODE_TTL_SECONDS,
      resendAfterSeconds: RESEND_AFTER_SECONDS,
    };
  }

  async verifyOtp(request: VerifyOtpRequest) {
    const { challengeId, code, userAgent } = parse(verifyOtpSchema, request);
    const email = await this.otp.verify(challengeId, code);
    const { accountId, isNewAccount, access, refresh } = await this.sessions.open(email, userAgent);
    return {
      accountId,
      isNewAccount,
      accessToken: access.token,
      accessExpiresAt: access.expiresAt,
      refreshToken: refresh.token,
      refreshExpiresAt: refresh.expiresAt,
    };
  }

  async getAccount(_request: GetAccountRequest, metadata: Metadata) {
    const { email, createdAt } = await this.sessions.account(requireIdentity(metadata).accountId);
    return { email, createdAt };
  }

  async listSessions(_request: ListSessionsRequest, metadata: Metadata) {
    const { accountId, sessionId } = requireIdentity(metadata);
    const open = await this.sessions.list(accountId);
    return {
      sessions: open.map((session) => ({
        id: session.id,
        userAgent: session.userAgent,
        createdAt: session.createdAt,
        lastSeenAt: session.rotatedAt ?? session.createdAt,
        isCurrent: session.id === sessionId,
      })),
    };
  }

  async revokeSession(request: RevokeSessionRequest, metadata: Metadata) {
    const { accountId } = requireIdentity(metadata);
    await this.sessions.revoke(accountId, parse(z.uuid(), request.sessionId));
    return {};
  }

  async revokeAllSessions(_request: RevokeAllSessionsRequest, metadata: Metadata) {
    return { revoked: await this.sessions.revokeAll(requireIdentity(metadata).accountId) };
  }
}
