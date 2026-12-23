'use client';

import { useQuery } from '@tanstack/react-query';
import { personalApi } from '../api/browser';
import { unwrap } from '../api/error';
import type { MyFilmState } from '../api/types';
import { useSession } from './use-session';

export const myFilmKey = (filmId: string) => ['my-film', filmId];
export const NOTHING_YET: MyFilmState = { vote: null, inWatchlist: false, review: null };

/** The personal part of a film page: my vote, my review, my list. One request for all three. */
export function useMyFilm(filmId: string) {
  const member = useSession() === 'member';
  return useQuery({
    queryKey: myFilmKey(filmId),
    enabled: member,
    queryFn: () =>
      unwrap(personalApi.GET('/api/v1/me/films/{id}', { params: { path: { id: filmId } } })),
  });
}
