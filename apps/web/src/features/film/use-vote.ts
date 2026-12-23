'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useRef, useSyncExternalStore } from 'react';
import { ApiError } from '@/shared/api/error';
import { loginLink } from '@/shared/lib/login-link';
import { fill } from '@/shared/lib/text';
import { formatTime } from '@/shared/lib/time';
import { useMyFilm } from '@/shared/lib/use-my-film';
import { useSendVote, useVoteOutcome } from '@/shared/lib/use-send-vote';
import { useSession } from '@/shared/lib/use-session';
import { keepVote, pendingVote, subscribeToVotes, type Vote } from '@/shared/lib/votes-outbox';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';

/** With the arrow keys the choice passes over other values on its way. Only the last one counts. */
const SETTLE_MS = 500;

/** My vote for a film: what it is now, how to change it and what to say about it. */
export function useVote(filmId: string) {
  const { locale } = useI18n();
  const router = useRouter();
  const path = usePathname();
  const member = useSession() === 'member';
  const saved = useMyFilm(filmId).data?.vote ?? null;
  const waiting = useSyncExternalStore(
    subscribeToVotes,
    () => pendingVote(filmId),
    () => undefined,
  );
  const { mutate } = useSendVote();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const logIn = () => router.push(loginLink(locale, path));
  const send = (vote: Vote) =>
    mutate(
      { filmId, vote },
      { onError: (error) => error instanceof ApiError && error.status === 401 && logIn() },
    );

  const cast = (vote: Vote) => {
    keepVote(filmId, vote);
    // After the login it leaves by itself.
    if (!member) return logIn();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => send(vote), SETTLE_MS);
  };

  return {
    vote: waiting === undefined ? saved : waiting,
    cast,
    message: useMessage(filmId, waiting !== undefined),
  };
}

function useMessage(filmId: string, waiting: boolean): string {
  const { locale, t } = useI18n();
  const session = useSession();
  const outcome = useVoteOutcome(filmId);

  if (waiting && session === 'visitor') return t.rating.waitsForLogin;
  if (outcome?.error) {
    const { error } = outcome;
    if (error instanceof ApiError && error.isTemporary) return waiting ? t.rating.saved : '';
    return errorText(error, t, locale);
  }
  const countsAt = outcome?.data?.countsAt;
  return countsAt ? fill(t.rating.countsLater, { time: formatTime(locale, countsAt) }) : '';
}
