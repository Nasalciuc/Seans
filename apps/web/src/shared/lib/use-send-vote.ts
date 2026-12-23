'use client';

import {
  type MutationState,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { personalApi } from '../api/browser';
import { unwrap } from '../api/error';
import { getAccount } from '../api/session';
import type { MyFilmState } from '../api/types';
import { watchRating } from './ratings';
import { myFilmKey } from './use-my-film';
import { useAccount } from './use-session';
import { pendingVote, settleVote, type Vote } from './votes-outbox';

/** `countsAt` is set for a new account: its votes join the average an hour later. */
interface Saved {
  owner: string;
  vote: Vote;
  countsAt: string | null;
}

const VOTES = 'vote';

/**
 * Takes the vote out of the outbox at the last moment. It waits for its turn behind others, and
 * until then the person can change it, take it back or leave.
 */
async function send(filmId: string): Promise<Saved | null> {
  const owner = getAccount();
  const vote = pendingVote(owner, filmId);
  if (!owner || vote === undefined) return null;
  try {
    return { owner, vote, countsAt: await put(filmId, vote) };
  } catch (error) {
    settleVote(owner, filmId, vote, error);
    throw error;
  }
}

async function put(filmId: string, vote: Vote): Promise<string | null> {
  const params = { params: { path: { id: filmId } } };
  if (vote === null) {
    await unwrap(personalApi.DELETE('/api/v1/films/{id}/vote', params));
    return null;
  }
  const body = { value: vote };
  return (await unwrap(personalApi.PUT('/api/v1/films/{id}/vote', { ...params, body }))).countsAt;
}

/** The only way a vote leaves this browser, whoever sends it: the film page or the outbox. */
export function useSendVote() {
  const queries = useQueryClient();
  const account = useAccount();
  return useMutation({
    mutationKey: [VOTES, account],
    // One at a time and in order, so the last press is also the last to arrive.
    scope: { id: VOTES },
    mutationFn: send,
    onSuccess: async (saved, filmId) => {
      if (!saved) return;
      const { owner, vote, countsAt } = saved;
      const queryKey = myFilmKey(owner, filmId);
      queries.setQueryData<MyFilmState>(queryKey, (state) => state && { ...state, vote });
      settleVote(owner, filmId, vote);
      if (countsAt === null) void watchRating(queries, filmId);
      await queries.invalidateQueries({ queryKey });
    },
  });
}

/** What became of the last vote for this film. */
export function useVoteOutcome(filmId: string) {
  return useMutationState({
    filters: {
      mutationKey: [VOTES, useAccount()],
      predicate: ({ state }) => state.status !== 'pending' && state.variables === filmId,
    },
    select: ({ state }) => state as MutationState<Saved | null, Error, string>,
  }).at(-1);
}
