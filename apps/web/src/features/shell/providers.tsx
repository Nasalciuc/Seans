'use client';

import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import type { ClientMessages, Locale } from '@/i18n';
import { ApiError } from '@/shared/api/error';
import { backoff } from '@/shared/lib/backoff';
import { mine } from '@/shared/lib/use-my-film';
import { useSendVote } from '@/shared/lib/use-send-vote';
import { useAccount } from '@/shared/lib/use-session';
import { claimVotes, sendPendingVotes, subscribeToOtherTabs } from '@/shared/lib/votes-outbox';
import { I18nProvider } from '@/shared/ui/i18n';

const SEND_AGAIN_MS = 20_000;

// Otherwise the page learns one task later that something is on its way, and a very fast second
// press comes before the button is disabled.
notifyManager.setScheduler(queueMicrotask);

const retryAfterOf = (error: unknown) =>
  error instanceof ApiError ? error.retryAfterSeconds : undefined;

const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      // Without a network we say so at once. The library would wait for it in silence.
      mutations: { networkMode: 'always' },
      queries: {
        networkMode: 'always',
        staleTime: 60_000,
        // Once, and only if waiting can help. The gateway has already tried its own second time.
        retry: (count, error) => count < 1 && error instanceof ApiError && error.isTemporary,
        retryDelay: (attempt, error) => backoff(attempt, retryAfterOf(error)),
      },
    },
  });

export function Providers({
  locale,
  t,
  children,
}: {
  locale: Locale;
  t: ClientMessages;
  children: ReactNode;
}) {
  const [client] = useState(createQueryClient);
  return (
    <I18nProvider locale={locale} t={t}>
      <QueryClientProvider client={client}>
        {children}
        <Forget />
        <PendingVotes />
      </QueryClientProvider>
    </I18nProvider>
  );
}

/** What was read about a person is forgotten once they have left, in whichever tab that was. */
function Forget() {
  const account = useAccount();
  const queries = useQueryClient();
  useEffect(() => () => queries.removeQueries({ queryKey: mine(account) }), [account, queries]);
  return null;
}

/** Sends the votes that are waiting, as soon as there is someone to send them for. */
function PendingVotes() {
  const account = useAccount();
  const queries = useQueryClient();
  const { mutateAsync } = useSendVote();

  // What another tab has sent is saved by now, and what this one knows about that film is old,
  // or is about to be: an answer still on its way may be from before.
  useEffect(() => {
    const films = { queryKey: mine(account, 'film') };
    return subscribeToOtherTabs(async () => {
      await queries.cancelQueries(films);
      await queries.invalidateQueries(films);
    });
  }, [account, queries]);

  useEffect(() => {
    if (!account) return;
    claimVotes(account);
    const send = () => sendPendingVotes(account, mutateAsync);
    void send();
    window.addEventListener('online', send);
    // The network can be fine and the service away. Not every browser comes back at once.
    const timer = setInterval(send, SEND_AGAIN_MS * (1 + Math.random()));
    return () => {
      window.removeEventListener('online', send);
      clearInterval(timer);
    };
  }, [account, mutateAsync]);

  return null;
}
