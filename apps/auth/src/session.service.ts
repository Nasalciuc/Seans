import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Database, Executor } from '@seans/common/db';
import { notFound, unauthenticated } from '@seans/common/errors';
import { InjectDb, InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { Periodic } from '@seans/common/periodic';
import {
  type AccessClaims,
  AccessTokenSigner,
  type RefreshClaims,
  RefreshTokens,
} from '@seans/common/tokens';
import { and, desc, eq, gt, inArray, isNull, lt, notInArray, or, type SQL, sql } from 'drizzle-orm';
import { CONFIG, type Config } from './config.js';
import { accounts, sessions } from './schema.js';
import { SessionGuard } from './session-guard.js';

type Account = typeof accounts.$inferSelect;
type AccessSubject = Pick<AccessClaims, 'accountId' | 'role' | 'sessionId'>;

export interface IssuedToken {
  token: string;
  expiresAt: Date;
}

export interface Refreshed {
  accountId: string;
  access: IssuedToken;
  /** Only when the one in the cookie has to be replaced. */
  refresh?: IssuedToken;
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
    this.refreshTokens = new RefreshTokens(config.REFRESH_SECRETS);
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
    const expiresAt = this.refreshExpiry();
    const { account, sessionId, isNewAccount } = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(accounts)
        .values({ email })
        .onConflictDoNothing()
        .returning();
      // Locked until the session is saved: whoever takes the role away meanwhile waits for us,
      // and then finds the session it has to close.
      const [account] = created
        ? [created]
        : await tx.select().from(accounts).where(eq(accounts.email, email)).for('share');
      if (!account) throw new Error('account disappeared during login');

      const [session] = await tx
        .insert(sessions)
        .values({ accountId: account.id, userAgent, expiresAt: new Date(expiresAt * 1000) })
        .returning({ id: sessions.id });
      if (!session) throw new Error('insert returned no session');
      return { account, sessionId: session.id, isNewAccount: created !== undefined };
    });

    const subject = { accountId: account.id, role: account.role, sessionId };
    return {
      accountId: account.id,
      isNewAccount,
      access: this.signAccess(subject),
      refresh: issued(this.refreshTokens.sign({ ...subject, generation: 0, expiresAt })),
    };
  }

  /**
   * Trades a refresh token for an access token.
   *
   * Nearly always this is arithmetic: check the signature, look in memory, sign. Once a day
   * per session the refresh token is replaced as well, so that a stolen copy shows up: the
   * thief or the owner will come back with an old one, and then the whole session is closed.
   */
  async refresh(token: string | undefined): Promise<Refreshed> {
    const claims = token ? this.refreshTokens.verify(token) : null;
    if (!claims) throw unauthenticated();
    if (this.guard.isClosed(claims.sessionId)) throw unauthenticated('session_closed');

    const answer = { accountId: claims.accountId, access: this.signAccess(claims) };
    const age = Date.now() / 1000 - claims.issuedAt;
    if (age < this.config.ROTATE_AFTER_SECONDS || this.guard.rotationSuspended) return answer;
    return { ...answer, refresh: await this.rotate(claims) };
  }

  private async rotate(claims: RefreshClaims): Promise<IssuedToken> {
    const { sessionId, generation } = claims;
    const next = { ...claims, generation: generation + 1, expiresAt: this.refreshExpiry() };
    let isOurs: boolean;
    try {
      isOurs = (await this.advance(claims, next)) || (await this.catchUp(claims, next));
    } catch (error) {
      // Rotation can wait for the database. The person cannot. We do not know whether it has
      // happened, so they keep the generation they had, in a token signed now: see `catchUp`.
      this.logger.warn({ err: error }, 'rotation postponed');
      return issued(this.refreshTokens.sign(claims));
    }
    if (isOurs) return issued(this.refreshTokens.sign(next));

    const [closed] = await this.close(eq(sessions.id, sessionId));
    if (closed) this.logger.warn({ sessionId }, 'an old refresh token came back: session closed');
    throw unauthenticated('session_closed');
  }

  private advance({ sessionId, generation }: RefreshClaims, next: RefreshClaims) {
    return this.renew(
      { generation: next.generation, rotatedAt: sql`now()`, expiresAt: next.expiresAt },
      and(eq(sessions.id, sessionId), eq(sessions.generation, generation)),
    );
  }

  /**
   * The token before the current one is not a stolen copy in two cases, and gets the current one:
   *
   * - The rotation has just happened. It was another tab.
   * - The token was signed in the very minute of the rotation. That is what `rotate` hands out
   *   when the database did its part and only the answer was lost.
   */
  private catchUp({ sessionId, issuedAt }: RefreshClaims, next: RefreshClaims) {
    const near = (moment: SQL) =>
      sql`abs(extract(epoch from ${sessions.rotatedAt} - ${moment})) < ${CONCURRENT_TAB_SECONDS}`;
    return this.renew(
      { expiresAt: next.expiresAt },
      and(
        eq(sessions.id, sessionId),
        eq(sessions.generation, next.generation),
        or(near(sql`now()`), near(sql`to_timestamp(${issuedAt})`)),
      ),
    );
  }

  /**
   * True if the session was found open. A token never outlives what is written here: two renewals
   * can end in the other order, and then the later end stays.
   */
  private async renew(
    { expiresAt, ...changes }: { expiresAt: number; generation?: number; rotatedAt?: SQL },
    where: SQL | undefined,
  ): Promise<boolean> {
    const found = await this.db
      .update(sessions)
      .set({
        ...changes,
        expiresAt: sql`greatest(${sessions.expiresAt}, to_timestamp(${expiresAt}))`,
      })
      .where(and(where, isNull(sessions.revokedAt)))
      .returning({ id: sessions.id });
    return found.length > 0;
  }

  /** A bad token is not a problem: it has nothing to close. */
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

  private async close(where: SQL | undefined) {
    const closed = await closeSessions(this.db, where);
    this.remember(closed);
    return closed;
  }

  private remember(closed: ClosedSession[]): void {
    for (const { id, expiresAt } of closed) this.guard.markClosed(id, expiresAt);
  }

  private signAccess({ accountId, role, sessionId }: AccessSubject) {
    return issued(this.accessTokens[role].sign({ accountId, role, sessionId }));
  }

  /** In seconds, as in the token: the database and the token must agree to the last one. */
  private refreshExpiry(): number {
    return Math.floor(Date.now() / 1000) + this.config.REFRESH_TTL_SECONDS;
  }

  /**
   * The configuration decides who is an administrator, and only this gives or takes the role:
   * an instance that still runs with the old list cannot give it back. Those on the list have
   * an account before their first login. Those taken off lose the role and their open sessions
   * together, because a session keeps the role it was opened with.
   */
  private async applyAdminList(): Promise<void> {
    const emails = this.config.ADMIN_EMAILS;
    const closed = await this.db.transaction(async (tx) => {
      if (emails.length > 0) {
        await tx
          .insert(accounts)
          .values(emails.map((email) => ({ email, role: 'admin' as const })))
          .onConflictDoUpdate({
            target: accounts.email,
            set: { role: 'admin' },
            setWhere: eq(accounts.role, 'user'),
          });
      }
      const notListed = emails.length > 0 ? notInArray(accounts.email, emails) : undefined;
      const demoted = await tx
        .update(accounts)
        .set({ role: 'user' })
        .where(and(eq(accounts.role, 'admin'), notListed))
        .returning({ id: accounts.id });
      const ids = demoted.map(({ id }) => id);
      return ids.length > 0 ? closeSessions(tx, inArray(sessions.accountId, ids)) : [];
    });
    this.remember(closed);
  }

  private async deleteExpired(): Promise<void> {
    await this.db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
  }
}

type ClosedSession = Pick<typeof sessions.$inferSelect, 'id' | 'expiresAt'>;

const closeSessions = (db: Executor, where: SQL | undefined): Promise<ClosedSession[]> =>
  db
    .update(sessions)
    .set({ revokedAt: sql`now()` })
    .where(and(where, isNull(sessions.revokedAt)))
    .returning({ id: sessions.id, expiresAt: sessions.expiresAt });

const issued = ({ token, expiresAt }: { token: string; expiresAt: number }): IssuedToken => ({
  token,
  expiresAt: new Date(expiresAt * 1000),
});
