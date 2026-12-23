'use client';

import { type QueryClient, useQuery } from '@tanstack/react-query';
import { personalApi } from '../api/browser';
import { unwrap } from '../api/error';
import type { MyFilmState } from '../api/types';
import { useAccount } from './use-session';

type Account = string | null | undefined;

/** Everything personal is kept under the account it belongs to, so nobody sees the last person's. */
export const mine = (account: Account, ...what: string[]) => ['mine', account, ...what];
export const myFilmKey = (account: Account, filmId: string) => mine(account, 'film', filmId);

/** A vote can wait for this answer, and the next vote waits for that one. */
const TIMEOUT_MS = 10_000;

/** The personal part of a film page: my vote, my review, my list. One request for all three. */
export function useMyFilm(filmId: string) {
  const account = useAccount();
  return useQuery({
    queryKey: myFilmKey(account, filmId),
    enabled: Boolean(account),
    queryFn: () =>
      unwrap(
        personalApi.GET('/api/v1/me/films/{id}', {
          params: { path: { id: filmId } },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      ),
  });
}

/**
 * Keeps what the server has just agreed to. An answer that is still on its way may be from before
 * that, and would bring the old state back, so nobody waits for it any more.
 */
export async function keepMyFilm(
  queries: QueryClient,
  account: Account,
  filmId: string,
  change: Partial<MyFilmState>,
): Promise<void> {
  const queryKey = myFilmKey(account, filmId);
  await queries.cancelQueries({ queryKey });
  const state = queries.setQueryData<MyFilmState>(queryKey, (old) => old && { ...old, ...change });
  // Nothing was known yet. What is asked now has the change in it, so that is worth waiting for.
  if (!state) await queries.invalidateQueries({ queryKey });
}
