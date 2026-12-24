import { DomainError } from '@seans/common/errors';
import {
  type GrpcHandlers,
  type Metadata,
  parse,
  requireCaller,
  requireIdentity,
  type ServerCall,
} from '@seans/common/grpc';
import { GrpcController } from '@seans/common/grpc-server';
import {
  type AddToWatchlistRequest,
  type DeleteReviewRequest,
  type DeleteVoteRequest,
  type GetFilmStatsRequest,
  type GetMyFilmStateRequest,
  type ListReviewsRequest,
  type ListWatchlistRequest,
  type PutReviewRequest,
  type PutVoteRequest,
  RatingServiceService,
  type RemoveFromWatchlistRequest,
  type Review,
} from '@seans/contracts/rating';
import { z } from 'zod';
import { FilmsService } from './films.service.js';
import { toRating } from './ratings.service.js';
import { ReviewsRepository } from './reviews.repository.js';
import { VotesRepository } from './votes.repository.js';

const filmId = z.object({ filmId: z.uuid() });
const voteSchema = filmId.extend({ value: z.int().min(1).max(10) });
const reviewSchema = filmId.extend({ body: z.string().trim().min(20).max(4000) });
const listSchema = filmId.extend({
  limit: z.int().min(1).max(50),
  cursor: z
    .literal('')
    .transform(() => undefined)
    .or(z.uuid()),
});
const NO_VOTES = { votes: 0, sum: 0, histogram: Array<number>(10).fill(0) };

@GrpcController('RatingService', RatingServiceService)
export class RatingController implements GrpcHandlers<typeof RatingServiceService> {
  constructor(
    private readonly votes: VotesRepository,
    private readonly reviews: ReviewsRepository,
    private readonly films: FilmsService,
  ) {}

  async putVote(request: PutVoteRequest, metadata: Metadata, call: ServerCall) {
    const { accountId } = requireIdentity(metadata);
    const { filmId, value } = parse(voteSchema, request);
    await this.films.mustBeOut(filmId);
    requireCaller(call);
    return { countsAt: await this.votes.put(accountId, filmId, value) };
  }

  async deleteVote(request: DeleteVoteRequest, metadata: Metadata) {
    const { accountId } = requireIdentity(metadata);
    await this.votes.remove(accountId, parse(filmId, request).filmId);
    return {};
  }

  /** Every film asked for gets an answer; no votes is an answer too. */
  async getFilmStats(request: GetFilmStatsRequest) {
    // Written as Postgres writes them, or a film would not be found below.
    const ids = parse(z.array(z.uuid().toLowerCase()).max(100), request.filmIds);
    const found = new Map((await this.votes.stats(ids)).map((stats) => [stats.filmId, stats]));
    return {
      stats: ids.map((id) => {
        const { votes, sum, histogram } = found.get(id) ?? NO_VOTES;
        return { ...toRating({ filmId: id, votes, sum }), histogram };
      }),
    };
  }

  async getMyFilmState(request: GetMyFilmStateRequest, metadata: Metadata) {
    const { accountId } = requireIdentity(metadata);
    const state = await this.reviews.stateOf(accountId, parse(filmId, request).filmId);
    return { ...state, review: state.review && toReview(state.review) };
  }

  async listReviews(request: ListReviewsRequest) {
    const { filmId, limit, cursor } = parse(listSchema, request);
    const rows = await this.reviews.list(filmId, cursor, limit + 1);
    const page = rows.slice(0, limit);
    return {
      reviews: page.map(toReview),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? '') : '',
    };
  }

  async putReview(request: PutReviewRequest, metadata: Metadata, call: ServerCall) {
    const { accountId } = requireIdentity(metadata);
    const { filmId, body } = parse(reviewSchema, request);
    await this.films.mustBeOut(filmId);
    requireCaller(call);
    await this.reviews.put(accountId, filmId, body);
    const review = await this.reviews.one(accountId, filmId);
    return { review: review && toReview(review) };
  }

  async deleteReview(request: DeleteReviewRequest, metadata: Metadata) {
    const { accountId } = requireIdentity(metadata);
    await this.reviews.remove(accountId, parse(filmId, request).filmId);
    return {};
  }

  async addToWatchlist(request: AddToWatchlistRequest, metadata: Metadata, call: ServerCall) {
    const { accountId } = requireIdentity(metadata);
    const id = parse(filmId, request).filmId;
    await this.films.mustExist(id);
    requireCaller(call);
    if (!(await this.reviews.addToWatchlist(accountId, id))) {
      throw new DomainError('FAILED_PRECONDITION', 'watchlist_full');
    }
    return {};
  }

  async removeFromWatchlist(request: RemoveFromWatchlistRequest, metadata: Metadata) {
    const { accountId } = requireIdentity(metadata);
    await this.reviews.removeFromWatchlist(accountId, parse(filmId, request).filmId);
    return {};
  }

  async listWatchlist(_request: ListWatchlistRequest, metadata: Metadata) {
    return { filmIds: await this.reviews.watchlist(requireIdentity(metadata).accountId) };
  }
}

type ReviewRow = Awaited<ReturnType<ReviewsRepository['list']>>[number];

const toReview = (row: ReviewRow): Review => ({ ...row, vote: row.vote ?? undefined });
