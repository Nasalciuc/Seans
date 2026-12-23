import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/shared/api/error';
import {
  keepVote,
  pendingVote,
  sendPendingVotes,
  settleVote,
  subscribeToVotes,
  type Vote,
} from '../src/shared/lib/votes-outbox';

const memory = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
});
beforeEach(() => memory.clear());

/** Sends as the page does: the answer, good or bad, is settled before anyone else hears of it. */
const sender = (answer: (filmId: string) => unknown = () => undefined) =>
  vi.fn(async (filmId: string, vote: Vote) => {
    const error = answer(filmId);
    settleVote(filmId, vote, error);
    if (error) throw error;
  });

describe('votes waiting to be sent', () => {
  it('keeps the last vote for each film and sends it once', async () => {
    keepVote('a', 7);
    keepVote('a', 9);
    keepVote('b', null);
    const send = sender();
    await sendPendingVotes(send);
    expect(send.mock.calls).toEqual([
      ['a', 9],
      ['b', null],
    ]);
    await sendPendingVotes(send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the service is busy', new ApiError(503, 'busy')],
    ['there is no network', new ApiError(0, 'unreachable')],
    ['nobody is logged in', new ApiError(401, 'login_required')],
  ])('keeps everything when %s, and does not insist', async (_name, error) => {
    keepVote('a', 7);
    keepVote('b', 8);
    const send = sender(() => error);
    await sendPendingVotes(send);
    expect(send).toHaveBeenCalledTimes(1);
    expect([pendingVote('a'), pendingVote('b')]).toEqual([7, 8]);
  });

  it('drops a vote the server will never accept, and goes on', async () => {
    keepVote('gone', 7);
    keepVote('b', 8);
    await sendPendingVotes(
      sender((filmId) => (filmId === 'gone' ? new ApiError(404, 'film_not_found') : undefined)),
    );
    expect([pendingVote('gone'), pendingVote('b')]).toEqual([undefined, undefined]);
  });

  it('does not lose a vote changed while the old one was on its way', () => {
    keepVote('a', 7);
    keepVote('a', 3);
    settleVote('a', 7, null);
    expect(pendingVote('a')).toBe(3);
  });

  it('tells the page about every change', () => {
    const listener = vi.fn();
    const stop = subscribeToVotes(listener);
    keepVote('a', 7);
    settleVote('a', 7, null);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    keepVote('a', 8);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('survives storage full of nonsense', () => {
    memory.set('seans.votes', '{oops');
    expect(pendingVote('a')).toBeUndefined();
  });
});
