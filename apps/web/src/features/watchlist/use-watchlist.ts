'use client';

import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { personalApi } from '@/shared/api/browser';
import { ApiError, unwrap } from '@/shared/api/error';
import { getAccount } from '@/shared/api/session';
import type { Film, MyFilmState } from '@/shared/api/types';
import { alone } from '@/shared/lib/alone';
import { mine, myFilmKey } from '@/shared/lib/use-my-film';
import { useAccount } from '@/shared/lib/use-session';
import { useI18n } from '@/shared/ui/i18n';

interface Toggle {
  account: string;
  filmId: string;
  add: boolean;
}

const TOGGLE = 'toggle-watchlist';
/** The next change waits for this one, in every tab. */
const TIMEOUT_MS = 20_000;

export function useWatchlist() {
  const { locale } = useI18n();
  const account = useAccount();
  return useQuery({
    queryKey: mine(account, 'watchlist', locale),
    enabled: Boolean(account),
    queryFn: () =>
      unwrap(personalApi.GET('/api/v1/me/watchlist', { params: { query: { locale } } })),
  });
}

/**
 * Puts a film on the list or takes it off. The saved data changes only after the server has
 * agreed. Until then the page shows what was asked for, from `usePendingToggles`, so after a
 * refusal there is nothing to put back.
 */
export function useToggleWatchlist() {
  const queries = useQueryClient();
  return useMutation({
    mutationKey: [TOGGLE, useAccount()],
    // One at a time in all tabs, so the last press is also the last to arrive.
    mutationFn: ({ account, filmId, add }: Toggle) =>
      alone('watchlist', async () => {
        // It may have waited behind another one, and the person may have left.
        if (getAccount() !== account) throw new ApiError(401, 'login_required');
        const request = {
          params: { path: { id: filmId } },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        };
        await (add
          ? unwrap(personalApi.PUT('/api/v1/me/watchlist/{id}', request))
          : unwrap(personalApi.DELETE('/api/v1/me/watchlist/{id}', request)));

        const inWatchlist = (state?: MyFilmState) => state && { ...state, inWatchlist: add };
        queries.setQueryData<MyFilmState>(myFilmKey(account, filmId), inWatchlist);
        if (add) return;
        const without = (list?: { films: Film[] }) =>
          list && { films: list.films.filter(({ id }) => id !== filmId) };
        queries.setQueriesData({ queryKey: mine(account, 'watchlist') }, without);
      }),
    onSuccess: async (_, { account, filmId }) => {
      const changed = [myFilmKey(account, filmId), mine(account, 'watchlist')];
      await Promise.all(changed.map((queryKey) => queries.invalidateQueries({ queryKey })));
    },
  });
}

/** By film: true if it is about to be on the list, false if it is about to leave it. */
export function usePendingToggles(): Map<string, boolean> {
  const pending = useMutationState({
    filters: { mutationKey: [TOGGLE, useAccount()], status: 'pending' },
    select: ({ state }) => state.variables as Toggle,
  });
  return new Map(pending.map(({ filmId, add }) => [filmId, add]));
}
