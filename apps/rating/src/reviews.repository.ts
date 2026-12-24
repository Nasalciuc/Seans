import { Injectable } from '@nestjs/common';
import type { Database } from '@seans/common/db';
import { InjectDb } from '@seans/common/infra';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { reviews, votes, watchlist } from './schema.js';

export const WATCHLIST_LIMIT = 500;
/** Any number, as long as no other pair of locks in this database begins with it. */
const WATCHLIST_LOCK = 7_302;

@Injectable()
export class ReviewsRepository {
  constructor(@InjectDb() private readonly db: Database) {}

  /** One review per person and film: writing again replaces the text, not its place. */
  async put(accountId: string, filmId: string, body: string): Promise<void> {
    await this.db
      .insert(reviews)
      .values({ accountId, filmId, body })
      .onConflictDoUpdate({
        target: [reviews.accountId, reviews.filmId],
        set: { body, updatedAt: sql`now()` },
      });
  }

  async remove(accountId: string, filmId: string): Promise<void> {
    await this.db.delete(reviews).where(ofPerson(reviews, accountId, filmId));
  }

  /** Newest first. The id is a UUID v7, so it is also the order in which they were written. */
  list(filmId: string, after: string | undefined, limit: number) {
    return this.withVotes()
      .where(and(eq(reviews.filmId, filmId), after ? lt(reviews.id, after) : undefined))
      .orderBy(desc(reviews.id))
      .limit(limit);
  }

  async one(accountId: string, filmId: string) {
    const [review] = await this.withVotes().where(ofPerson(reviews, accountId, filmId));
    return review;
  }

  /** Everything personal on a film page, in one round trip each. */
  async stateOf(accountId: string, filmId: string) {
    const [vote, listed, review] = await Promise.all([
      this.db
        .select({ value: votes.value })
        .from(votes)
        .where(ofPerson(votes, accountId, filmId)),
      this.db.$count(watchlist, ofPerson(watchlist, accountId, filmId)),
      this.one(accountId, filmId),
    ]);
    return { vote: vote[0]?.value, inWatchlist: listed > 0, review };
  }

  /** Returns false when the list is full. A film that is already on it is always welcome. */
  addToWatchlist(accountId: string, filmId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // One at a time for each person, or two requests could both take the last place.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${WATCHLIST_LOCK}, hashtext(${accountId}))`,
      );
      if ((await tx.$count(watchlist, ofPerson(watchlist, accountId, filmId))) > 0) return true;
      const listed = await tx.$count(watchlist, eq(watchlist.accountId, accountId));
      if (listed >= WATCHLIST_LIMIT) return false;
      await tx.insert(watchlist).values({ accountId, filmId });
      return true;
    });
  }

  async removeFromWatchlist(accountId: string, filmId: string): Promise<void> {
    await this.db.delete(watchlist).where(ofPerson(watchlist, accountId, filmId));
  }

  async watchlist(accountId: string): Promise<string[]> {
    const rows = await this.db
      .select({ filmId: watchlist.filmId })
      .from(watchlist)
      .where(eq(watchlist.accountId, accountId))
      .orderBy(desc(watchlist.addedAt))
      .limit(WATCHLIST_LIMIT);
    return rows.map((row) => row.filmId);
  }

  private withVotes() {
    return this.db
      .select({
        id: reviews.id,
        filmId: reviews.filmId,
        authorId: reviews.accountId,
        body: reviews.body,
        createdAt: reviews.createdAt,
        updatedAt: reviews.updatedAt,
        vote: votes.value,
      })
      .from(reviews)
      .leftJoin(
        votes,
        and(eq(votes.accountId, reviews.accountId), eq(votes.filmId, reviews.filmId)),
      )
      .$dynamic();
  }
}

const ofPerson = (
  table: typeof reviews | typeof votes | typeof watchlist,
  accountId: string,
  filmId: string,
) => and(eq(table.accountId, accountId), eq(table.filmId, filmId));
