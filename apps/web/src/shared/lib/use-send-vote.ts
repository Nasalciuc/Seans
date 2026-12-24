'use client';

import {
  type MutationState,
  type QueryClient,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { personalApi } from '../api/browser';
import { unwrap } from '../api/error';
import { type Account, getAccount } from '../api/session';
import { alone } from './alone';
import { watchRating } from './ratings';
import { keepMyFilm, myFilmKey } from './use-my-film';
import { useAccount } from './use-session';
import { lastBallot, settleVote, type Vote } from './votes-outbox';

/** `countsAt` is set for a new account: its votes join the average an hour later. */
interface Saved {
  owner: string;
  countsAt: string | null;
}

const VOTES = 'vote';

/**
 * One at a time in all tabs, so the last press is also the last to arrive. The vote is taken out
 * of the outbox only when its turn comes: until then the person can change it, take it back or
 * leave.
 */
const send = (queries: QueryClient, owner: Account, filmId: string): Promise<Saved | null> =>
  alone('votes', async () => {
    // Somebody else can be here by now, and their votes leave under their own name.
    if (!owner || getAccount() !== owner) return null;
    const ballot = lastBallot(owner, filmId);
    if (!ballot) return null;
    const { vote } = ballot;
    try {
      const countsAt = await put(owner, filmId, vote);
      await keepMyFilm(queries, owner, filmId, { vote });
      settleVote(owner, ballot);
      return { owner, countsAt };
    } catch (error) {
      settleVote(owner, ballot, error);
      throw error;
    }
  });

async function put(owner: string, filmId: string, vote: Vote): Promise<string | null> {
  const api = personalApi(owner);
  const request = { params: { path: { id: filmId } } };
  if (vote === null) {
    await unwrap(api.DELETE('/api/v1/films/{id}/vote', request));
    return null;
  }
  const body = { value: vote };
  return (await unwrap(api.PUT('/api/v1/films/{id}/vote', { ...request, body }))).countsAt;
}

/** The only way a vote leaves this browser, whoever sends it: the film page or the outbox. */
export function useSendVote() {
  const queries = useQueryClient();
  const account = useAccount();
  return useMutation({
    mutationKey: [VOTES, account],
    mutationFn: (filmId: string) => send(queries, account, filmId),
    onSuccess: async (saved, filmId) => {
      if (!saved) return;
      if (saved.countsAt === null) void watchRating(queries, filmId);
      await queries.invalidateQueries({ queryKey: myFilmKey(saved.owner, filmId) });
    },
  });
}

/** What became of the last vote for this film. Null is a second try that found nothing to send. */
export function useVoteOutcome(filmId: string) {
  return useMutationState({
    filters: {
      mutationKey: [VOTES, useAccount()],
      predicate: ({ state }) =>
        state.status !== 'pending' && state.data !== null && state.variables === filmId,
    },
    select: ({ state }) => state as MutationState<Saved | null, Error, string>,
  }).at(-1);
}
