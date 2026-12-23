import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/shared/api/error';
import {
  claimVotes,
  keepVote,
  pendingVote,
  sendPendingVotes,
  settleVote,
  subscribeToVotes,
  votesOutlivePage,
} from '../src/shared/lib/votes-outbox';

const memory = new Map<string, string>();
const storage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
};
vi.stubGlobal('localStorage', storage);
beforeEach(() => memory.clear());

const ANA = 'ana';
const ION = 'ion';
const NOBODY = null;

/** Sends as the page does: what is pending at that moment, and the answer is settled at once. */
const sender = (owner: string, answer: (filmId: string) => unknown = () => undefined) => {
  const sent: [string, unknown][] = [];
  const send = async (filmId: string) => {
    const vote = pendingVote(owner, filmId);
    if (vote === undefined) return;
    sent.push([filmId, vote]);
    await Promise.resolve();
    const error = answer(filmId);
    settleVote(owner, filmId, vote, error);
    if (error) throw error;
  };
  return { sent, send };
};

describe('votes waiting to be sent', () => {
  it('keeps the last vote for each film and sends it once', async () => {
    keepVote(ANA, 'a', 7);
    keepVote(ANA, 'a', 9);
    keepVote(ANA, 'b', null);
    const { sent, send } = sender(ANA);
    await sendPendingVotes(ANA, send);
    await sendPendingVotes(ANA, send);
    expect(sent).toEqual([
      ['a', 9],
      ['b', null],
    ]);
  });

  it.each([
    ['the service is busy', new ApiError(503, 'busy')],
    ['there is no network', new ApiError(0, 'unreachable')],
    ['nobody is logged in', new ApiError(401, 'login_required')],
  ])('keeps everything when %s, and does not insist', async (_name, error) => {
    keepVote(ANA, 'a', 7);
    keepVote(ANA, 'b', 8);
    const { sent, send } = sender(ANA, () => error);
    await sendPendingVotes(ANA, send);
    expect(sent).toHaveLength(1);
    expect([pendingVote(ANA, 'a'), pendingVote(ANA, 'b')]).toEqual([7, 8]);
  });

  it('drops a vote the server will never accept, and goes on', async () => {
    keepVote(ANA, 'gone', 7);
    keepVote(ANA, 'b', 8);
    const gone = new ApiError(404, 'film_not_found');
    const { send } = sender(ANA, (filmId) => (filmId === 'gone' ? gone : undefined));
    await sendPendingVotes(ANA, send);
    expect([pendingVote(ANA, 'gone'), pendingVote(ANA, 'b')]).toEqual([undefined, undefined]);
  });

  it('does not lose a vote changed while the old one was on its way', () => {
    keepVote(ANA, 'a', 7);
    keepVote(ANA, 'a', 3);
    settleVote(ANA, 'a', 7);
    expect(pendingVote(ANA, 'a')).toBe(3);
  });

  it('sends what the person wants by then, not what was there when it began', async () => {
    for (const filmId of ['a', 'b', 'c']) keepVote(ANA, filmId, 7);
    const { sent, send } = sender(ANA, (filmId) => {
      if (filmId === 'a') {
        keepVote(ANA, 'b', 2);
        settleVote(ANA, 'c', 7);
      }
    });
    await sendPendingVotes(ANA, send);
    expect(sent).toEqual([
      ['a', 7],
      ['b', 2],
    ]);
  });

  it('never sends one person’s votes for another', async () => {
    keepVote(ANA, 'a', 1);
    keepVote(ION, 'b', 9);
    const { sent, send } = sender(ION);
    claimVotes(ION);
    await sendPendingVotes(ION, send);
    expect(sent).toEqual([['b', 9]]);
    expect(pendingVote(ANA, 'a')).toBe(1);
  });

  it('gives the votes of a visitor to whoever logs in', () => {
    keepVote(ANA, 'a', 4);
    keepVote(NOBODY, 'a', 8);
    keepVote(NOBODY, 'b', 6);
    claimVotes(ANA);
    expect([pendingVote(ANA, 'a'), pendingVote(ANA, 'b')]).toEqual([8, 6]);
    expect([pendingVote(NOBODY, 'a'), pendingVote(NOBODY, 'b')]).toEqual([undefined, undefined]);
  });

  it('tells the page about every change', () => {
    const listener = vi.fn();
    const stop = subscribeToVotes(listener);
    keepVote(ANA, 'a', 7);
    settleVote(ANA, 'a', 7);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    keepVote(ANA, 'a', 8);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('hears about the votes of another tab, for as long as somebody listens', () => {
    const tab = new EventTarget();
    vi.stubGlobal('addEventListener', tab.addEventListener.bind(tab));
    vi.stubGlobal('removeEventListener', tab.removeEventListener.bind(tab));
    const changed = (key: string) => Object.assign(new Event('storage'), { key });

    const listener = vi.fn();
    const stop = subscribeToVotes(listener);
    tab.dispatchEvent(changed('seans.votes'));
    tab.dispatchEvent(changed('seans.theme'));
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    tab.dispatchEvent(changed('seans.votes'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('survives storage full of nonsense', () => {
    memory.set('seans.votes', '{oops');
    expect(pendingVote(ANA, 'a')).toBeUndefined();
  });
});

describe('a browser that does not let us write', () => {
  const { setItem } = storage;
  afterEach(() => {
    storage.setItem = setItem;
  });

  it('keeps the votes for as long as the page is open, and does not promise more', () => {
    keepVote(NOBODY, 'a', 5);
    storage.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    keepVote(NOBODY, 'b', 8);
    expect([pendingVote(NOBODY, 'a'), pendingVote(NOBODY, 'b')]).toEqual([5, 8]);
    expect(votesOutlivePage()).toBe(false);

    storage.setItem = setItem;
    keepVote(NOBODY, 'c', 1);
    expect(votesOutlivePage()).toBe(true);
    expect(memory.get('seans.votes')).toContain('"b":8');
  });
});
