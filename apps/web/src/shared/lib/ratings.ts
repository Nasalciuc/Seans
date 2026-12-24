import type { QueryClient } from '@tanstack/react-query';
import { sleep } from './backoff';

export const ratingsKey = (filmId: string) => ['ratings', filmId];

/** How long a CDN can go on giving the answer from before a change: see `PublicCache`. */
export const SHARED_COPY_MS = 11_000;

/** Votes are added up once a second, and the answer is then kept for a few more. */
const LOOK_AGAIN_MS = [1500, 2000, 3000, 5000];

/** After a vote: brings the new average to the page, if this film is still on the screen. */
export async function watchRating(queries: QueryClient, filmId: string): Promise<void> {
  for (const pause of LOOK_AGAIN_MS) {
    await sleep(pause);
    await queries.invalidateQueries({ queryKey: ratingsKey(filmId) });
  }
}
