'use client';

import { useQuery } from '@tanstack/react-query';
import { personalApi } from '../api/browser';
import { unwrap } from '../api/error';
import { useAccount } from './use-session';

type Account = string | null | undefined;

/** Everything personal is kept under the account it belongs to, so nobody sees the last person's. */
export const mine = (account: Account, ...what: string[]) => ['mine', account, ...what];
export const myFilmKey = (account: Account, filmId: string) => mine(account, 'film', filmId);

/** The personal part of a film page: my vote, my review, my list. One request for all three. */
export function useMyFilm(filmId: string) {
  const account = useAccount();
  return useQuery({
    queryKey: myFilmKey(account, filmId),
    enabled: Boolean(account),
    queryFn: () =>
      unwrap(personalApi.GET('/api/v1/me/films/{id}', { params: { path: { id: filmId } } })),
  });
}
