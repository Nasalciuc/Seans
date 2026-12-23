import { Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { EventBus } from '@seans/common/events';
import { InjectLogger } from '@seans/common/infra';
import type { Logger } from '@seans/common/logger';
import { Periodic } from '@seans/common/periodic';
import { average, weighted } from './score.js';
import { type Stats, VotesRepository } from './votes.repository.js';

const TICK_MS = 1000;

/** Turns saved votes into ratings, once a second, away from the people who are voting. */
@Injectable()
export class RatingsService implements OnModuleInit, OnApplicationShutdown {
  private readonly job: Periodic;

  constructor(
    private readonly votes: VotesRepository,
    private readonly bus: EventBus,
    @InjectLogger() private readonly logger: Logger,
  ) {
    this.job = new Periodic('add-up-votes', TICK_MS, () => this.tick(), logger);
  }

  onModuleInit(): void {
    this.job.start();
  }

  onApplicationShutdown(): Promise<void> {
    return this.job.stop();
  }

  private async tick(): Promise<void> {
    await this.votes.addUp();
    await this.announce();
  }

  /** The catalogue keeps a copy of each rating, to sort its lists by it. */
  private async announce(): Promise<void> {
    const changed = await this.votes.takeForAnnouncement();
    const results = await Promise.allSettled(
      changed.map((stats) =>
        this.bus.publish('rating.film.updated', toRating(stats), {
          occurredAt: stats.changedAt.toISOString(),
        }),
      ),
    );
    const announced = changed.filter((_, i) => results[i]?.status === 'fulfilled');
    await this.votes.markAnnounced(announced);
    const failed = changed.length - announced.length;
    if (failed > 0) this.logger.warn({ films: failed }, 'ratings not announced, will try again');
  }
}

export const toRating = (stats: Pick<Stats, 'filmId' | 'votes' | 'sum'>) => ({
  filmId: stats.filmId,
  votes: stats.votes,
  average: average(stats),
  weighted: weighted(stats),
});
