import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ApiError } from '../src/shared/api/error';
import {
  type Ballot,
  claimVotes,
  keepVote,
  lastBallot,
  pendingVote,
  sendPendingVotes,
  settleVote,
  subscribeToVotes,
  votesOutlivePage,
} from '../src/shared/lib/votes-outbox';

const memory = new Map<string, string>();
const storage = {
  get length() {
    return memory.size;
  },
  key: (i: number) => [...memory.keys()][i] ?? null,
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
};
vi.stubGlobal('localStorage', storage);
beforeEach(() => memory.clear());

const ANA = 'ana';
const ION = 'ion';
const NOBODY = null;

const ballot = (owner: string, filmId: string): Ballot => {
  const found = lastBallot(owner, filmId);
  if (!found) throw new Error(`no vote for ${filmId}`);
  return found;
};

/** Sends as the page does: what is pending at that moment, and the answer is settled at once. */
const sender = (owner: string, answer: (filmId: string) => unknown = () => undefined) => {
  const sent: [string, unknown][] = [];
  const send = async (filmId: string) => {
    const taken = lastBallot(owner, filmId);
    if (!taken) return;
    sent.push([filmId, taken.vote]);
    await Promise.resolve();
    const error = answer(filmId);
    settleVote(owner, taken, error);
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
    const sent = ballot(ANA, 'a');
    keepVote(ANA, 'a', 3);
    settleVote(ANA, sent);
    expect(pendingVote(ANA, 'a')).toBe(3);
  });

  it('sends what the person wants by then, not what was there when it began', async () => {
    for (const filmId of ['a', 'b', 'c']) keepVote(ANA, filmId, 7);
    const { sent, send } = sender(ANA, (filmId) => {
      if (filmId === 'a') {
        keepVote(ANA, 'b', 2);
        settleVote(ANA, ballot(ANA, 'c'));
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
    settleVote(ANA, ballot(ANA, 'a'));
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
    tab.dispatchEvent(changed('seans.vote/ana/a/1-x'));
    tab.dispatchEvent(changed('seans.theme'));
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    tab.dispatchEvent(changed('seans.vote/ana/a/1-x'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('survives storage full of nonsense', () => {
    memory.set('seans.vote/ana/a/1-x', '{oops');
    expect(pendingVote(ANA, 'a')).toBeUndefined();
  });
});

describe('two tabs', () => {
  const openTab = async () => {
    vi.resetModules();
    return import('../src/shared/lib/votes-outbox');
  };

  it('do not overwrite each other’s votes', async () => {
    const [one, two] = [await openTab(), await openTab()];
    one.keepVote(ANA, 'a', 7);
    two.keepVote(ANA, 'b', 8);
    one.keepVote(ANA, 'c', 9);
    for (const tab of [one, two]) {
      expect(['a', 'b', 'c'].map((filmId) => tab.pendingVote(ANA, filmId))).toEqual([7, 8, 9]);
    }
  });

  it('know which vote came later, also when the clock is set back', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 18, 20) });
    onTestFinished(() => void vi.useRealTimers());
    const [one, two] = [await openTab(), await openTab()];
    one.keepVote(ANA, 'a', 7);
    const sent = one.lastBallot(ANA, 'a');
    vi.setSystemTime(Date.UTC(2026, 11, 18, 19));
    two.keepVote(ANA, 'a', 3);
    if (sent) one.settleVote(ANA, sent);
    expect(two.pendingVote(ANA, 'a')).toBe(3);

    // Also if the later one was given by a visitor, who then turned out to be Ana.
    vi.setSystemTime(Date.UTC(2026, 11, 18, 18));
    one.keepVote(NOBODY, 'a', 9);
    two.claimVotes(ANA);
    expect(one.pendingVote(ANA, 'a')).toBe(9);
  });

  it('know which vote came later in the same millisecond', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const [one, two] = [await openTab(), await openTab()];
    for (let i = 0; i < 20; i++) {
      one.keepVote(ANA, 'a', 7);
      const sent = one.lastBallot(ANA, 'a');
      two.keepVote(ANA, 'a', 3);
      if (sent) one.settleVote(ANA, sent);
      expect(two.pendingVote(ANA, 'a')).toBe(3);
      memory.clear();
    }
  });

  it('let the later vote win, whoever sent the other one', async () => {
    const [one, two] = [await openTab(), await openTab()];
    // What the second tab writes at the same moment, before it hears about the first.
    one.keepVote(ANA, 'a', 7);
    const first = [...memory];
    const sent = one.lastBallot(ANA, 'a');
    await new Promise((resolve) => setTimeout(resolve, 2));
    two.keepVote(ANA, 'a', 3);
    for (const [key, value] of first) memory.set(key, value);

    expect(one.pendingVote(ANA, 'a')).toBe(3);
    if (sent) one.settleVote(ANA, sent);
    expect(two.pendingVote(ANA, 'a')).toBe(3);

    // And once the later one is saved, the earlier one must not go after it.
    for (const [key, value] of first) memory.set(key, value);
    const last = two.lastBallot(ANA, 'a');
    if (last) two.settleVote(ANA, last);
    expect(memory.size).toBe(0);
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

    // What other tabs write is still seen, and the vote is not lost when somebody logs in.
    memory.set('seans.vote/ana/c/1-x', '4');
    claimVotes(ANA);
    expect(['a', 'b', 'c'].map((filmId) => pendingVote(ANA, filmId))).toEqual([5, 8, 4]);

    storage.setItem = setItem;
    for (const filmId of ['a', 'b']) settleVote(ANA, ballot(ANA, filmId));
    expect(votesOutlivePage()).toBe(true);
  });
});
