'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { personalApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import { forgetSession, getAccount, logOut, type Account as Mark } from '@/shared/api/session';
import type { Me, SessionList } from '@/shared/api/types';
import { deviceName } from '@/shared/lib/device';
import { loginLink } from '@/shared/lib/login-link';
import { fill } from '@/shared/lib/text';
import { formatDate } from '@/shared/lib/time';
import { keepMine, mine } from '@/shared/lib/use-my-film';
import { useAccount } from '@/shared/lib/use-session';
import { button, field } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
import { NoAnswer } from '@/shared/ui/no-answer';
import { Problem } from '@/shared/ui/problem';

export function Account() {
  const { locale, t } = useI18n();
  const account = useAccount();
  const me = useQuery({
    queryKey: mine(account, 'me'),
    enabled: Boolean(account),
    queryFn: () => unwrap(personalApi(account).GET('/api/v1/me')),
  });

  if (account === null) {
    return (
      <Empty title={t.account.loginFirst}>
        <Link href={loginLink(locale, `/${locale}/cont`)} className={button('primary')}>
          {t.header.login}
        </Link>
      </Empty>
    );
  }
  if (account === undefined) return <div className="min-h-96" aria-busy="true" />;

  // Each part asks for its own, so that one can always leave, whatever does not answer.
  return (
    <div className="grid max-w-2xl gap-12">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <p className="min-h-lh basis-full">
          {me.data && fill(t.account.signedInAs, { email: me.data.email })}
        </p>
        <Link href={`/${locale}/lista`} className={button('quiet')}>
          {t.header.list}
        </Link>
        <LogOut />
      </div>
      {me.data && <Name key={me.data.id} me={me.data} />}
      {!me.data && <NoAnswer to={me} />}
      {/* As tall as the form, so that nothing moves when it comes. */}
      {me.isPending && <div className="min-h-52.5 sm:min-h-37.5" aria-busy="true" />}
      <Devices />
    </div>
  );
}

/**
 * Once a session is over: nothing of that person stays in memory, and the account page is left.
 * Unless somebody else has logged in meanwhile, in another tab. Then the page is theirs.
 */
function useLeave() {
  const { locale } = useI18n();
  const router = useRouter();
  const queries = useQueryClient();
  return (account: Mark) => {
    queries.removeQueries({ queryKey: mine(account) });
    if (getAccount() === null) router.push(`/${locale}`);
  };
}

function LogOut() {
  const { t } = useI18n();
  const account = useAccount();
  const leave = useLeave();
  const out = useMutation({ mutationFn: logOut, onSuccess: (_, account) => leave(account) });
  return (
    <>
      <button
        type="button"
        onClick={() => out.mutate(account)}
        disabled={out.isPending}
        className={button('quiet')}
      >
        {t.account.logout}
      </button>
      <Problem error={out.error} />
    </>
  );
}

function Name({ me }: { me: Me }) {
  const { locale, t } = useI18n();
  const queries = useQueryClient();
  const account = useAccount();
  /** Null until something is typed. Until then the field follows the server. */
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? me.displayName;
  const save = useMutation({
    mutationFn: (displayName: string) =>
      unwrap(personalApi(account).PATCH('/api/v1/me', { body: { displayName, locale } })),
    onSuccess: async (updated, sent) => {
      await keepMine<Me>(queries, account, ['me'], () => updated);
      // What was typed in the meantime stays.
      setTyped((latest) => (latest === sent ? null : latest));
    },
  });
  // About the name that was sent. With another one in the field, it says nothing any more.
  const problem = save.variables === name ? save.error : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(name);
  };
  return (
    <form onSubmit={submit} className="grid gap-2">
      <label htmlFor="nume" className="font-display text-lg font-semibold">
        {t.account.name}
      </label>
      <p id="nume-ajutor" className="text-sm text-muted">
        {t.account.nameHint}
      </p>
      <div className="flex flex-wrap gap-3 pt-1">
        <input
          id="nume"
          value={name}
          maxLength={40}
          autoComplete="nickname"
          onChange={(event) => setTyped(event.target.value)}
          aria-invalid={problem !== null}
          aria-describedby="nume-ajutor nume-stare"
          className={`${field} flex-[1_1_16rem]`}
        />
        <button
          type="submit"
          disabled={save.isPending || name.trim() === me.displayName}
          className={button('plain')}
        >
          {t.account.save}
        </button>
      </div>
      <p id="nume-stare" aria-live="polite" className="min-h-6 text-sm">
        {problem && errorText(problem, t, locale)}
        {save.isSuccess && name === me.displayName && t.account.savedName}
      </p>
    </form>
  );
}

function Devices() {
  const { locale, t } = useI18n();
  const queries = useQueryClient();
  const leave = useLeave();
  const account = useAccount();
  const api = personalApi(account);
  const queryKey = mine(account, 'sessions');
  const sessions = useQuery({
    queryKey,
    queryFn: () => unwrap(api.GET('/api/v1/me/sessions')),
  });
  const close = useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE('/api/v1/me/sessions/{id}', { params: { path: { id } } })),
    onSuccess: async (_, closed) => {
      // If the new list does not come, the old one is at least right about this device.
      await keepMine<SessionList | undefined>(
        queries,
        account,
        ['sessions'],
        (list) => list && { sessions: list.sessions.filter(({ id }) => id !== closed) },
      );
      await queries.invalidateQueries({ queryKey });
    },
  });
  const closeAll = useMutation({
    mutationFn: async (account: Mark) => {
      await unwrap(personalApi(account).DELETE('/api/v1/me/sessions'));
      // All of them are closed by now, this one too. Only the cookies are left.
      await logOut(account).catch(() => forgetSession(account));
    },
    onSuccess: (_, account) => leave(account),
  });
  const isClosing = close.isPending || closeAll.isPending;
  // As tall as the list with this device alone.
  if (sessions.isPending) return <div className="min-h-28.5" aria-busy="true" />;
  if (!sessions.data) return <NoAnswer to={sessions} />;
  return (
    <section aria-labelledby="dispozitive">
      <h2 id="dispozitive" className="mb-3 font-display text-lg font-semibold">
        {t.account.devices}
      </h2>
      <NoAnswer to={sessions} />
      <ul className="border-t border-line">
        {sessions.data.sessions.map((session) => (
          <li
            key={session.id}
            className="flex min-h-18 flex-wrap items-center justify-between gap-x-6 border-b border-line py-2"
          >
            <span>
              <span className="font-semibold">
                {deviceName(session.userAgent) ?? t.account.unknownDevice}
              </span>
              {session.isCurrent && ` (${t.account.thisDevice})`}
              <span className="block text-sm text-muted">
                {fill(t.account.since, { date: formatDate(locale, session.createdAt) })}
              </span>
            </span>
            {!session.isCurrent && (
              <button
                type="button"
                onClick={() => {
                  closeAll.reset();
                  close.mutate(session.id);
                }}
                disabled={isClosing}
                className={button('quiet')}
              >
                {t.account.close}
              </button>
            )}
          </li>
        ))}
      </ul>
      {sessions.data.sessions.length > 1 && (
        <button
          type="button"
          onClick={() => {
            close.reset();
            closeAll.mutate(account);
          }}
          disabled={isClosing}
          className={button('quiet', 'mt-2')}
        >
          {t.account.closeAll}
        </button>
      )}
      <Problem error={close.error ?? closeAll.error} />
    </section>
  );
}
