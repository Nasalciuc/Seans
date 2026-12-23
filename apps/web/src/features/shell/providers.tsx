'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import type { ClientMessages, Locale } from '@/i18n';
import { ApiError } from '@/shared/api/error';
import { backoff } from '@/shared/lib/backoff';
import { useSendVote } from '@/shared/lib/use-send-vote';
import { useSession } from '@/shared/lib/use-session';
import { sendPendingVotes } from '@/shared/lib/votes-outbox';
import { I18nProvider } from '@/shared/ui/i18n';

const SEND_AGAIN_MS = 20_000;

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
        <PendingVotes />
      </QueryClientProvider>
    </I18nProvider>
  );
}

/** Sends the votes that are waiting, as soon as there is someone to send them for. */
function PendingVotes() {
  const member = useSession() === 'member';
  const { mutateAsync } = useSendVote();

  useEffect(() => {
    if (!member) return;
    const send = () => sendPendingVotes((filmId, vote) => mutateAsync({ filmId, vote }));
    void send();
    window.addEventListener('online', send);
    // The network can be fine and the service away. Not every browser comes back at once.
    const timer = setInterval(send, SEND_AGAIN_MS * (1 + Math.random()));
    return () => {
      window.removeEventListener('online', send);
      clearInterval(timer);
    };
  }, [member, mutateAsync]);

  return null;
}
