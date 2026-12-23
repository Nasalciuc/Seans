import { ApiError } from '../api/error';
import { isEverythingKept, readStored, removeStored, store, storedKeys } from './storage';

/**
 * Every vote is written down here first and sent after that, so it survives a lost connection,
 * a busy service, a closed tab and a login in the middle. The last vote for a film wins,
 * exactly as on the server.
 *
 * Each account has its own votes, and only it can send them. Those given before a login belong
 * to nobody, until somebody logs in.
 *
 * Every vote has a key of its own, which is written once. So tabs that vote at the same moment
 * do not overwrite each other, and whoever has sent a vote removes that one, never one that came
 * after it.
 */

const PREFIX = 'seans.vote/';
const NOBODY = '';
/** Null takes the vote back. */
export type Vote = number | null;
/** The mark of an account, or null for a visitor. */
type Owner = string | null;

export interface Ballot {
  key: string;
  filmId: string;
  vote: Vote;
}

const boxOf = (owner: Owner) => `${PREFIX}${owner ?? NOBODY}/`;
const stampOf = (key: string) => key.slice(key.lastIndexOf('/') + 1);

/**
 * Later than every vote that is still here, whichever tab wrote it and whatever the clock says.
 * The random part is for two tabs at the same instant.
 */
function newStamp(): string {
  const others = storedKeys()
    .filter((key) => key.startsWith(PREFIX))
    .map((key) => Number.parseInt(stampOf(key), 10) || 0);
  const time = Math.max(Date.now(), ...others.map((other) => other + 1));
  return `${time}-${Math.random().toString(36).slice(2, 8)}`;
}

/** In the order in which they were given. */
function ballotsOf(owner: Owner): Ballot[] {
  const box = boxOf(owner);
  return storedKeys()
    .filter((key) => key.startsWith(box))
    .flatMap((key) => {
      const [filmId = ''] = key.slice(box.length).split('/');
      const text = readStored(key) ?? '';
      if (text === 'null') return { key, filmId, vote: null };
      return /^\d+$/.test(text) ? { key, filmId, vote: Number(text) } : [];
    })
    .sort((a, b) => (stampOf(a.key) < stampOf(b.key) ? -1 : 1));
}

const listeners = new Set<() => void>();
function notify(): void {
  for (const listener of listeners) listener();
}

/** Another tab has voted, or a vote of its has reached the server. */
export function subscribeToOtherTabs(listener: () => void): () => void {
  const onStorage = ({ key }: StorageEvent) => {
    if (key === null || key.startsWith(PREFIX)) listener();
  };
  globalThis.addEventListener?.('storage', onStorage);
  return () => globalThis.removeEventListener?.('storage', onStorage);
}

export function subscribeToVotes(listener: () => void): () => void {
  listeners.add(listener);
  const stop = subscribeToOtherTabs(listener);
  return () => {
    listeners.delete(listener);
    stop();
  };
}

/** The one that counts, if there are more. */
export const lastBallot = (owner: Owner, filmId: string): Ballot | undefined =>
  ballotsOf(owner).findLast((ballot) => ballot.filmId === filmId);

export const pendingVote = (owner: Owner, filmId: string): Vote | undefined =>
  lastBallot(owner, filmId)?.vote;

export function keepVote(owner: Owner, filmId: string, vote: Vote): void {
  const before = ballotsOf(owner).filter((ballot) => ballot.filmId === filmId);
  store(`${boxOf(owner)}${filmId}/${newStamp()}`, String(vote));
  for (const { key } of before) removeStored(key);
  notify();
}

/** False if the browser does not let us write: then they last as long as the page. */
export const votesOutlivePage = isEverythingKept;

/** Whoever logs in is the one who voted here before. */
export function claimVotes(owner: string): void {
  const unclaimed = ballotsOf(null);
  if (unclaimed.length === 0) return;
  for (const { key, vote } of unclaimed) {
    store(boxOf(owner) + key.slice(boxOf(null).length), String(vote));
    removeStored(key);
  }
  notify();
}

/** Trying again later can help. Any other refusal is final, for example if the film is gone. */
const willPass = (error: unknown) =>
  !(error instanceof ApiError) || error.isTemporary || error.status === 401;

/** The server has answered. Unless it was only busy, this vote and those before it are done. */
export function settleVote(owner: Owner, { key, filmId }: Ballot, error?: unknown): void {
  if (error && willPass(error)) return;
  for (const ballot of ballotsOf(owner)) {
    if (ballot.filmId === filmId && stampOf(ballot.key) <= stampOf(key)) removeStored(ballot.key);
  }
  notify();
}

/** Sends what is waiting. At the first vote that has to wait longer, the others wait with it. */
export async function sendPendingVotes(
  owner: string,
  send: (filmId: string) => Promise<unknown>,
): Promise<void> {
  for (const filmId of new Set(ballotsOf(owner).map((ballot) => ballot.filmId))) {
    await send(filmId).catch(() => undefined);
    if (pendingVote(owner, filmId) !== undefined) return;
  }
}
