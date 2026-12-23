import { ApiError } from '../api/error';
import { outlivesPage, readStored, writeStored } from './storage';

/**
 * Every vote is written down here first and sent after that, so it survives a lost connection,
 * a busy service, a closed tab and a login in the middle. The last vote for a film wins,
 * exactly as on the server.
 *
 * Each account has its own votes, and only it can send them. Those given before a login belong
 * to nobody, until somebody logs in.
 */

const KEY = 'seans.votes';
const NOBODY = '';
/** Null takes the vote back. */
export type Vote = number | null;
/** The mark of an account, or null for a visitor. */
type Owner = string | null;
type Votes = Record<string, Vote>;

const listeners = new Set<() => void>();
function notify(): void {
  for (const listener of listeners) listener();
}
/** Another tab has voted, or has sent what was waiting. */
const onStorage = ({ key }: StorageEvent) => {
  if (key === KEY || key === null) notify();
};
export const subscribeToVotes = (listener: () => void) => {
  if (listeners.size === 0) globalThis.addEventListener?.('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) globalThis.removeEventListener?.('storage', onStorage);
  };
};

const readAll = () => readStored<Record<string, Votes>>(KEY, {});
const votesOf = (owner: Owner): Votes => readAll()[owner ?? NOBODY] ?? {};
function write(owner: Owner, votes: Votes): void {
  const { [owner ?? NOBODY]: _, ...others } = readAll();
  const hasVotes = Object.keys(votes).length > 0;
  writeStored(KEY, hasVotes ? { ...others, [owner ?? NOBODY]: votes } : others);
  notify();
}

export const pendingVote = (owner: Owner, filmId: string): Vote | undefined =>
  votesOf(owner)[filmId];

export const keepVote = (owner: Owner, filmId: string, vote: Vote): void =>
  write(owner, { ...votesOf(owner), [filmId]: vote });

/** False if the browser does not let us write: then they last as long as the page. */
export const votesOutlivePage = (): boolean => outlivesPage(KEY);

/** Whoever logs in is the one who voted here before. */
export function claimVotes(owner: string): void {
  const unclaimed = votesOf(null);
  if (Object.keys(unclaimed).length === 0) return;
  write(owner, { ...votesOf(owner), ...unclaimed });
  write(null, {});
}

/** Trying again later can help. Any other refusal is final, for example if the film is gone. */
const willPass = (error: unknown) =>
  !(error instanceof ApiError) || error.isTemporary || error.status === 401;

/** The server has answered. Unless it was only busy, there is nothing left to send. */
export function settleVote(owner: Owner, filmId: string, vote: Vote, error?: unknown): void {
  const { [filmId]: kept, ...others } = votesOf(owner);
  // Someone may have voted again while this vote was on its way.
  if (kept === vote && !(error && willPass(error))) write(owner, others);
}

/** Sends what is waiting. At the first vote that has to wait longer, the others wait with it. */
export async function sendPendingVotes(
  owner: string,
  send: (filmId: string) => Promise<unknown>,
): Promise<void> {
  for (const filmId of Object.keys(votesOf(owner))) {
    await send(filmId).catch(() => undefined);
    if (pendingVote(owner, filmId) !== undefined) return;
  }
}
