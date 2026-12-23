'use client';

import {
  type MutationState,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { personalApi } from '../api/browser';
import { unwrap } from '../api/error';
import type { MyFilmState } from '../api/types';
import { watchRating } from './ratings';
import { myFilmKey } from './use-my-film';
import { settleVote, type Vote } from './votes-outbox';

interface Ballot {
  filmId: string;
  vote: Vote;
}
/** `countsAt` is set for a new account: its votes join the average an hour later. */
interface Saved {
  countsAt: string | null;
}

const VOTES = ['vote'];

async function send({ filmId, vote }: Ballot): Promise<Saved> {
  const params = { params: { path: { id: filmId } } };
  if (vote !== null) {
    return unwrap(personalApi.PUT('/api/v1/films/{id}/vote', { ...params, body: { value: vote } }));
  }
  await unwrap(personalApi.DELETE('/api/v1/films/{id}/vote', params));
  return { countsAt: null };
}

/** The only way a vote leaves this browser, whoever sends it: the film page or the outbox. */
export function useSendVote() {
  const queries = useQueryClient();
  return useMutation({
    mutationKey: VOTES,
    // One at a time and in order, so the last press is also the last to arrive.
    scope: { id: 'votes' },
    mutationFn: send,
    onSuccess: async ({ countsAt }, { filmId, vote }) => {
      if (countsAt === null) void watchRating(queries, filmId);
      const queryKey = myFilmKey(filmId);
      queries.setQueryData<MyFilmState>(queryKey, (state) => state && { ...state, vote });
      await queries.invalidateQueries({ queryKey });
    },
    onSettled: (_, error, { filmId, vote }) => settleVote(filmId, vote, error),
  });
}

/** What became of the last vote for this film. */
export function useVoteOutcome(filmId: string) {
  return useMutationState({
    filters: {
      mutationKey: VOTES,
      predicate: ({ state }) =>
        state.status !== 'pending' && (state.variables as Ballot | undefined)?.filmId === filmId,
    },
    select: ({ state }) => state as MutationState<Saved, Error, Ballot>,
  }).at(-1);
}
