'use client';

import { useSyncExternalStore } from 'react';
import { getAccount, subscribe } from '../api/session';

/**
 * The mark of the account that is logged in, null for a visitor. Undefined in the page as it
 * comes from the server: that page is the same for everyone.
 */
export const useAccount = (): string | null | undefined =>
  useSyncExternalStore(subscribe, getAccount, () => undefined);

export type SessionStatus = 'unknown' | 'visitor' | 'member';

export function useSession(): SessionStatus {
  const account = useAccount();
  if (account === undefined) return 'unknown';
  return account === null ? 'visitor' : 'member';
}
