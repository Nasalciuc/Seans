import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DomainError, tooMany, unavailable } from '@seans/common/errors';
import { EventBus } from '@seans/common/events';
import { InjectLogger, InjectRedisState } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { type Limit, RateLimiter } from '@seans/common/rate-limit';
import type { Redis } from '@seans/common/redis';
import { CONFIG, type Config } from './config.js';

export const CODE_TTL_SECONDS = 5 * 60;
export const RESEND_AFTER_SECONDS = 60;
const MAX_ATTEMPTS = 5;

/**
 * The order matters: whoever types the email of somebody else stops at the limits of their own
 * address. The hours of the last two do not begin together, so they can take twice five codes in
 * an hour of that person, and a third is still left. And these two come last, so a refusal of the
 * others costs nothing there.
 */
const PER_IP: Limit = { name: 'otp_ip', max: 30, windowSeconds: 600 };
const RESEND: Limit = { name: 'otp_resend', max: 1, windowSeconds: RESEND_AFTER_SECONDS };
const ALL: Limit = { name: 'otp_all', max: 600, windowSeconds: 60 };
const PER_IP_AND_EMAIL: Limit = { name: 'otp_ip_email', max: 5, windowSeconds: 3600 };
const PER_EMAIL: Limit = { name: 'otp_email', max: 15, windowSeconds: 3600 };

/** Compare, count the attempt and burn the code in one step, or two guesses could race. */
const CHECK = `
local mac = redis.call('HGET', KEYS[1], 'mac')
if not mac then return { 'expired' } end
if mac == ARGV[1] then
  local email = redis.call('HGET', KEYS[1], 'email')
  redis.call('DEL', KEYS[1])
  return { 'ok', email }
end
local left = tonumber(ARGV[2]) - redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if left <= 0 then
  redis.call('DEL', KEYS[1])
  return { 'burned' }
end
return { 'wrong', tostring(left) }
`;

@Injectable()
export class OtpService {
  constructor(
    @InjectRedisState() private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @InjectLogger() private readonly logger: Logger,
    private readonly limiter: RateLimiter,
    private readonly bus: EventBus,
  ) {}

  /** Returns the id of the challenge the code belongs to. */
  async send(request: { email: string; locale: string; ip: string }): Promise<string> {
    const { email, locale, ip } = request;
    await this.enforce(PER_IP, ip, 'otp_too_many');
    await this.enforce(RESEND, `${ip}|${email}`, 'otp_wait');
    await this.enforce(ALL, 'all', 'otp_busy');
    await this.enforce(PER_IP_AND_EMAIL, `${ip}|${email}`, 'otp_too_many');
    await this.enforce(PER_EMAIL, email, 'otp_too_many');

    const challengeId = randomBytes(18).toString('base64url');
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    // Taken before the code is saved, so that no email goes out after the code has expired.
    const expiresAt = new Date(Date.now() + CODE_TTL_SECONDS * 1000);
    try {
      await this.redis
        .multi()
        .hset(keyOf(challengeId), { mac: this.mac(challengeId, code), email, attempts: 0 })
        .expire(keyOf(challengeId), CODE_TTL_SECONDS)
        .exec();
      // Not through the outbox: a lost code costs a minute and one more click, and a late one is
      // worthless. The minute stays also when this fails, because the code may still have left.
      await this.bus.publish('auth.otp.requested', { email, code, locale, expiresAt });
    } catch (error) {
      this.logger.error({ err: error }, 'could not send a code');
      throw unavailable('otp_unavailable');
    }
    return challengeId;
  }

  /** Returns the address that proved it can read its mail. */
  async verify(challengeId: string, code: string): Promise<string> {
    const [outcome, value] = (await this.redis
      .eval(CHECK, 1, keyOf(challengeId), this.mac(challengeId, code), MAX_ATTEMPTS)
      .catch((error) => {
        this.logger.error({ err: error }, 'could not check a code');
        throw unavailable('otp_unavailable');
      })) as [string, string?];

    if (outcome === 'ok' && value) return value;
    if (outcome === 'wrong') {
      throw new DomainError('INVALID_ARGUMENT', 'otp_wrong', { attemptsLeft: Number(value) });
    }
    throw new DomainError('FAILED_PRECONDITION', 'otp_expired');
  }

  private mac(challengeId: string, code: string): string {
    return createHmac('sha256', this.config.OTP_PEPPER)
      .update(`${challengeId}|${code}`)
      .digest('base64url');
  }

  private async enforce(limit: Limit, subject: string, reason: string): Promise<void> {
    const result = await this.limiter.hit(limit, subject);
    if (!result.allowed) throw tooMany(reason, result.retryAfterSeconds);
  }
}

const keyOf = (challengeId: string) => `otp:${challengeId}`;
