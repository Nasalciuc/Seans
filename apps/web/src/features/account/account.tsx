'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { personalApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import { forgetSession, logOut } from '@/shared/api/session';
import type { Me } from '@/shared/api/types';
import { deviceName } from '@/shared/lib/device';
import { loginLink } from '@/shared/lib/login-link';
import { fill } from '@/shared/lib/text';
import { formatDate } from '@/shared/lib/time';
import { mine } from '@/shared/lib/use-my-film';
import { useAccount } from '@/shared/lib/use-session';
import { button, field } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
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
  if (me.isError && !me.data) return <TryAgain error={me.error} again={me.refetch} />;
  if (!me.data) return <div className="min-h-96" aria-busy="true" />;

  return (
    <div className="grid max-w-2xl gap-12">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <p>{fill(t.account.signedInAs, { email: me.data.email })}</p>
        <Link href={`/${locale}/lista`} className={button('quiet')}>
          {t.header.list}
        </Link>
        <LogOut />
      </div>
      <Name key={me.data.id} me={me.data} />
      <Devices />
    </div>
  );
}

function TryAgain({ error, again }: { error: Error; again: () => unknown }) {
  const { locale, t } = useI18n();
  return (
    <Empty alert title={errorText(error, t, locale)}>
      <button type="button" onClick={() => again()} className={button('plain')}>
        {t.errors.retry}
      </button>
    </Empty>
  );
}

/** Once the session is over: nothing personal stays in memory, and the account page is left. */
function useLeave() {
  const { locale } = useI18n();
  const router = useRouter();
  const queries = useQueryClient();
  return () => {
    queries.removeQueries({ queryKey: ['mine'] });
    router.push(`/${locale}`);
  };
}

function LogOut() {
  const { t } = useI18n();
  const account = useAccount();
  const out = useMutation({ mutationFn: () => logOut(account), onSuccess: useLeave() });
  return (
    <>
      <button
        type="button"
        onClick={() => out.mutate()}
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
  const queryKey = mine(account, 'me');
  const [name, setName] = useState(me.displayName);
  const save = useMutation({
    mutationFn: (displayName: string) =>
      unwrap(personalApi(account).PATCH('/api/v1/me', { body: { displayName, locale } })),
    onSuccess: async (updated, sent) => {
      // An answer still on its way may be from before the change.
      await queries.cancelQueries({ queryKey });
      queries.setQueryData(queryKey, updated);
      // What was typed in the meantime stays.
      setName((typed) => (typed === sent ? updated.displayName : typed));
    },
  });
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
          onChange={(event) => setName(event.target.value)}
          aria-invalid={save.isError}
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
        {save.isError && errorText(save.error, t, locale)}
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
    onSuccess: () => queries.invalidateQueries({ queryKey }),
  });
  const closeAll = useMutation({
    mutationFn: async () => {
      await unwrap(api.DELETE('/api/v1/me/sessions'));
      // All of them are closed by now, this one too. Only the cookies are left. Not in `onSuccess`:
      // by then the page can be somebody else's, and so would be the account.
      await logOut(account).catch(forgetSession);
    },
    onSuccess: leave,
  });
  const isClosing = close.isPending || closeAll.isPending;
  if (sessions.isPending) return null;
  if (!sessions.data) return <TryAgain error={sessions.error} again={sessions.refetch} />;
  return (
    <section aria-labelledby="dispozitive">
      <h2 id="dispozitive" className="mb-3 font-display text-lg font-semibold">
        {t.account.devices}
      </h2>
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
                onClick={() => close.mutate(session.id)}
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
          onClick={() => closeAll.mutate()}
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
