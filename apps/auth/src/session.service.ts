import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { notFound, unauthenticated } from '@seans/common/errors';
import { InjectDb, InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { Periodic } from '@seans/common/periodic';
import { AccessTokenSigner, type RefreshClaims, RefreshTokens } from '@seans/common/tokens';
import { and, desc, eq, gt, inArray, isNull, lt, notInArray, sql } from 'drizzle-orm';
import { CONFIG, type Config } from './config.js';
import { accounts, sessions } from './schema.js';
import { SessionGuard } from './session-guard.js';

type Account = typeof accounts.$inferSelect;

export interface IssuedToken {
  token: string;
  expiresAt: Date;
}

/** Two tabs can refresh in the same second. The slower one is not a thief. */
const CONCURRENT_TAB_SECONDS = 60;
const HOUR_MS = 60 * 60 * 1000;

@Injectable()
export class SessionService implements OnModuleInit, OnApplicationShutdown {
  private readonly accessTokens: { user: AccessTokenSigner; admin: AccessTokenSigner };
  private readonly refreshTokens: RefreshTokens;
  private readonly cleanup: Periodic;

  constructor(
    @InjectDb() private readonly db: Database,
    @Inject(CONFIG) private readonly config: Config,
    @InjectLogger() private readonly logger: Logger,
    private readonly guard: SessionGuard,
  ) {
    const key = config.ACCESS_PRIVATE_KEY;
    this.accessTokens = {
      user: new AccessTokenSigner(key, config.ACCESS_TTL_SECONDS),
      admin: new AccessTokenSigner(key, config.ADMIN_ACCESS_TTL_SECONDS),
    };
    this.refreshTokens = new RefreshTokens(config.REFRESH_SECRETS, config.REFRESH_TTL_SECONDS);
    this.cleanup = new Periodic('expired-sessions', HOUR_MS, () => this.deleteExpired(), logger);
  }

  async onModuleInit(): Promise<void> {
    await this.applyAdminList();
    this.cleanup.start();
  }

  onApplicationShutdown(): Promise<void> {
    return this.cleanup.stop();
  }

  /** Opens a session for an address that has just been proven. The first login creates the account. */
  async open(email: string, userAgent: string) {
    const role = this.config.ADMIN_EMAILS.includes(email) ? 'admin' : 'user';
    const [created] = await this.db
      .insert(accounts)
      .values({ email, role })
      .onConflictDoNothing()
      .returning();
    const account = created ?? (await this.accountByEmail(email));

    const [session] = await this.db
      .insert(sessions)
      .values({ accountId: account.id, userAgent, expiresAt: this.refreshExpiry() })
      .returning({ id: sessions.id });
    if (!session) throw new Error('insert returned no session');

    const subject = { accountId: account.id, role: account.role, sessionId: session.id };
    return {
      accountId: account.id,
      isNewAccount: created !== undefined,
      access: this.signAccess(subject),
      refresh: this.signRefresh({ ...subject, generation: 0 }),
    };
  }

  /**
   * Trades a refresh token for an access token.
   *
   * Nearly always this is arithmetic: check the signature, look in memory, sign. Once a day
   * per session the refresh token is replaced as well, so that a stolen copy shows up: the
   * thief or the owner will come back with an old one, and then the whole session is closed.
   */
  async refresh(
    token: string | undefined,
  ): Promise<{ access: IssuedToken; refresh?: IssuedToken }> {
    const claims = token ? this.refreshTokens.verify(token) : null;
    if (!claims) throw unauthenticated();
    if (this.guard.isClosed(claims.sessionId)) throw unauthenticated('session_closed');

    const age = Date.now() / 1000 - claims.issuedAt;
    if (age < this.config.ROTATE_AFTER_SECONDS || this.guard.rotationSuspended) {
      return { access: this.signAccess(claims) };
    }
    return this.rotate(claims);
  }

  private async rotate(claims: RefreshClaims) {
    const { sessionId, generation } = claims;
    const access = this.signAccess(claims);
    let current: { generation: number } | undefined;
    try {
      [current] = await this.db
        .update(sessions)
        .set({
          generation: sql`${sessions.generation} + 1`,
          rotatedAt: sql`now()`,
          expiresAt: this.refreshExpiry(),
        })
        .where(
          and(
            eq(sessions.id, sessionId),
            eq(sessions.generation, generation),
            isNull(sessions.revokedAt),
          ),
        )
        .returning({ generation: sessions.generation });
      current ??= await this.recentlyRotated(claims);
    } catch (error) {
      // Rotation can wait for the database. The person cannot.
      this.logger.warn({ err: error }, 'rotation postponed');
      return { access };
    }
    if (current) {
      return {
        access,
        refresh: this.signRefresh({ ...claims, generation: current.generation }),
      };
    }

    const [closed] = await this.close(eq(sessions.id, sessionId));
    if (closed) this.logger.warn({ sessionId }, 'an old refresh token came back: session closed');
    throw unauthenticated('session_closed');
  }

  private async recentlyRotated({ sessionId, generation }: RefreshClaims) {
    const [session] = await this.db
      .select({ generation: sessions.generation })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, sessionId),
          eq(sessions.generation, generation + 1),
          isNull(sessions.revokedAt),
          gt(sessions.rotatedAt, sql`now() - make_interval(secs => ${CONCURRENT_TAB_SECONDS})`),
        ),
      );
    return session;
  }

  /** Logging out never fails: a bad token has nothing to close. */
  async logout(token: string | undefined): Promise<void> {
    const claims = token ? this.refreshTokens.verify(token) : null;
    if (claims) await this.close(eq(sessions.id, claims.sessionId));
  }

  async account(accountId: string): Promise<Account> {
    const [account] = await this.db.select().from(accounts).where(eq(accounts.id, accountId));
    if (!account) throw unauthenticated();
    return account;
  }

  list(accountId: string) {
    return this.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.accountId, accountId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, sql`now()`),
        ),
      )
      .orderBy(desc(sessions.id))
      .limit(50);
  }

  async revoke(accountId: string, sessionId: string): Promise<void> {
    const mine = and(eq(sessions.id, sessionId), eq(sessions.accountId, accountId));
    const closed = await this.close(mine);
    if (closed.length === 0) throw notFound('session_not_found');
  }

  async revokeAll(accountId: string): Promise<number> {
    return (await this.close(eq(sessions.accountId, accountId))).length;
  }

  private async close(where: ReturnType<typeof and>) {
    const closed = await this.db
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(and(where, isNull(sessions.revokedAt)))
      .returning({ id: sessions.id, expiresAt: sessions.expiresAt });
    for (const session of closed) this.guard.markClosed(session.id, session.expiresAt);
    return closed;
  }

  private signAccess({
    accountId,
    role,
    sessionId,
  }: Omit<RefreshClaims, 'generation' | 'issuedAt' | 'expiresAt'>) {
    return issued(this.accessTokens[role].sign({ accountId, role, sessionId }));
  }

  private signRefresh(subject: Omit<RefreshClaims, 'issuedAt' | 'expiresAt'>) {
    return issued(this.refreshTokens.sign(subject));
  }

  private refreshExpiry(): Date {
    return new Date(Date.now() + this.config.REFRESH_TTL_SECONDS * 1000);
  }

  private async accountByEmail(email: string): Promise<Account> {
    const [account] = await this.db.select().from(accounts).where(eq(accounts.email, email));
    if (!account) throw new Error('account disappeared during login');
    return account;
  }

  /**
   * The configuration decides who is an administrator. Someone taken off the list loses the
   * role and their open sessions at the next deploy.
   */
  private async applyAdminList(): Promise<void> {
    const emails = this.config.ADMIN_EMAILS;
    const listed = emails.length > 0 ? inArray(accounts.email, emails) : sql`false`;
    const notListed = emails.length > 0 ? notInArray(accounts.email, emails) : sql`true`;
    await this.db.update(accounts).set({ role: 'admin' }).where(listed);
    const demoted = await this.db
      .update(accounts)
      .set({ role: 'user' })
      .where(and(eq(accounts.role, 'admin'), notListed))
      .returning({ id: accounts.id });
    for (const { id } of demoted) await this.revokeAll(id);
  }

  private async deleteExpired(): Promise<void> {
    await this.db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
  }
}

const issued = ({ token, expiresAt }: { token: string; expiresAt: number }): IssuedToken => ({
  token,
  expiresAt: new Date(expiresAt * 1000),
});
