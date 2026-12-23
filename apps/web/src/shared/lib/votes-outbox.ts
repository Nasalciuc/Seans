import { ApiError } from '../api/error';
import { readStored, writeStored } from './storage';

/**
 * Every vote is written down here first and sent after that, so it survives a lost connection,
 * a busy service, a closed tab and a login in the middle. The last vote for a film wins,
 * exactly as on the server.
 */

const KEY = 'seans.votes';
/** Null takes the vote back. */
export type Vote = number | null;
type Pending = Record<string, Vote>;

const listeners = new Set<() => void>();
export const subscribeToVotes = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const read = () => readStored<Pending>(KEY, {});
function write(pending: Pending): void {
  writeStored(KEY, pending);
  for (const listener of listeners) listener();
}

export const pendingVote = (filmId: string): Vote | undefined => read()[filmId];
export const keepVote = (filmId: string, vote: Vote): void => write({ ...read(), [filmId]: vote });

/** Trying again later can help. Any other refusal is final, for example if the film is gone. */
const willPass = (error: unknown) =>
  !(error instanceof ApiError) || error.isTemporary || error.status === 401;

/** The server has answered. Unless it was only busy, there is nothing left to send. */
export function settleVote(filmId: string, vote: Vote, error: unknown): void {
  const { [filmId]: kept, ...others } = read();
  // Someone may have voted again while this vote was on its way.
  if (kept === vote && !(error && willPass(error))) write(others);
}

/** Sends what is waiting. At the first vote that has to wait longer, the others wait with it. */
export async function sendPendingVotes(
  send: (filmId: string, vote: Vote) => Promise<unknown>,
): Promise<void> {
  for (const [filmId, vote] of Object.entries(read())) {
    await send(filmId, vote).catch(() => undefined);
    if (pendingVote(filmId) !== undefined) return;
  }
}
