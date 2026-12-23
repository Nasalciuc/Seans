'use client';

import { useSyncExternalStore } from 'react';
import { getStatus, type SessionStatus, subscribe } from '../api/session';

/** "unknown" in the page as it comes from the server: that page is the same for everyone. */
export const useSession = (): SessionStatus =>
  useSyncExternalStore(subscribe, getStatus, () => 'unknown');
