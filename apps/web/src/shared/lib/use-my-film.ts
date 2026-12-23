'use client';

import { type QueryClient, useQuery } from '@tanstack/react-query';
import { personalApi } from '../api/browser';
import { unwrap } from '../api/error';
import type { Account } from '../api/session';
import type { MyFilmState } from '../api/types';
import { useAccount } from './use-session';

/** Everything personal is kept under the account it belongs to, so nobody sees the last person's. */
export const mine = (account: Account, ...what: string[]) => ['mine', account, ...what];
export const myFilmKey = (account: Account, filmId: string) => mine(account, 'film', filmId);

/** Only a part of it, if something was saved before the first answer came. */
type Known = Partial<MyFilmState>;

/** The personal part of a film page: my vote, my review, my list. One request for all three. */
export function useMyFilm(filmId: string) {
  const account = useAccount();
  return useQuery({
    queryKey: myFilmKey(account, filmId),
    enabled: Boolean(account),
    queryFn: (): Promise<Known> => {
      const params = { path: { id: filmId } };
      return unwrap(personalApi(account).GET('/api/v1/me/films/{id}', { params }));
    },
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
  change: Known,
): Promise<void> {
  const queryKey = myFilmKey(account, filmId);
  await queries.cancelQueries({ queryKey });
  queries.setQueryData<Known>(queryKey, (known) => ({ ...known, ...change }));
}
