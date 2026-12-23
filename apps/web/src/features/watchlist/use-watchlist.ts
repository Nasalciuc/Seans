'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { personalApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import type { Film, MyFilmState } from '@/shared/api/types';
import { myFilmKey, NOTHING_YET } from '@/shared/lib/use-my-film';
import { useSession } from '@/shared/lib/use-session';
import { useI18n } from '@/shared/ui/i18n';

export function useWatchlist() {
  const { locale } = useI18n();
  const member = useSession() === 'member';
  return useQuery({
    queryKey: ['watchlist', locale],
    enabled: member,
    queryFn: () =>
      unwrap(personalApi.GET('/api/v1/me/watchlist', { params: { query: { locale } } })),
  });
}

/** Changes the list at once and puts it back if the server says no. */
export function useToggleWatchlist(filmId: string) {
  const queries = useQueryClient();
  const params = { params: { path: { id: filmId } } };
  return useMutation({
    mutationFn: (add: boolean) =>
      add
        ? unwrap(personalApi.PUT('/api/v1/me/watchlist/{id}', params))
        : unwrap(personalApi.DELETE('/api/v1/me/watchlist/{id}', params)),
    onMutate: async (add) => {
      await queries.cancelQueries({ queryKey: myFilmKey(filmId) });
      const before = queries.getQueryData<MyFilmState>(myFilmKey(filmId));
      queries.setQueryData<MyFilmState>(myFilmKey(filmId), (state = NOTHING_YET) => ({
        ...state,
        inWatchlist: add,
      }));
      if (!add) {
        queries.setQueriesData<{ films: Film[] }>({ queryKey: ['watchlist'] }, (list) =>
          list ? { films: list.films.filter((film) => film.id !== filmId) } : list,
        );
      }
      return { before };
    },
    onError: (_error, _add, context) => {
      queries.setQueryData(myFilmKey(filmId), context?.before);
    },
    onSettled: () => queries.invalidateQueries({ queryKey: ['watchlist'] }),
  });
}
