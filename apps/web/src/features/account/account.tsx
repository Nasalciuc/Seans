'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { personalApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import { logout } from '@/shared/api/session';
import type { Me } from '@/shared/api/types';
import { deviceName } from '@/shared/lib/device';
import { loginLink } from '@/shared/lib/login-link';
import { fill } from '@/shared/lib/text';
import { formatDate } from '@/shared/lib/time';
import { useSession } from '@/shared/lib/use-session';
import { button, field } from '@/shared/ui/button';
import { Empty } from '@/shared/ui/empty';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';

export function Account() {
  const { locale, t } = useI18n();
  const session = useSession();
  const me = useQuery({
    queryKey: ['me'],
    enabled: session === 'member',
    queryFn: () => unwrap(personalApi.GET('/api/v1/me')),
  });

  if (session === 'visitor') {
    return (
      <Empty title={t.account.loginFirst}>
        <Link href={loginLink(locale, `/${locale}/cont`)} className={button('primary')}>
          {t.header.login}
        </Link>
      </Empty>
    );
  }
  if (me.isError) {
    return (
      <Empty title={errorText(me.error, t, locale)}>
        <button type="button" onClick={() => me.refetch()} className={button('plain')}>
          {t.errors.retry}
        </button>
      </Empty>
    );
  }
  if (!me.data) return <div className="min-h-96" aria-busy="true" />;

  return (
    <div className="grid max-w-2xl gap-12">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <p>{fill(t.account.signedInAs, { email: me.data.email })}</p>
        <Link href={`/${locale}/lista`} className={button('quiet')}>
          {t.header.list}
        </Link>
        <Logout />
      </div>
      <Name me={me.data} />
      <Devices />
    </div>
  );
}

function Logout() {
  const { locale, t } = useI18n();
  const router = useRouter();
  const queries = useQueryClient();
  const leave = async () => {
    await logout();
    queries.clear();
    router.push(`/${locale}`);
  };
  return (
    <button type="button" onClick={leave} className={button('quiet')}>
      {t.account.logout}
    </button>
  );
}

function Name({ me }: { me: Me }) {
  const { locale, t } = useI18n();
  const queries = useQueryClient();
  const [name, setName] = useState(me.displayName);
  const save = useMutation({
    mutationFn: (displayName: string) =>
      unwrap(personalApi.PATCH('/api/v1/me', { body: { displayName, locale } })),
    onSuccess: (updated) => {
      queries.setQueryData(['me'], updated);
      setName(updated.displayName);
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
  const router = useRouter();
  const queries = useQueryClient();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => unwrap(personalApi.GET('/api/v1/me/sessions')),
  });
  const close = useMutation({
    mutationFn: (id: string) =>
      unwrap(personalApi.DELETE('/api/v1/me/sessions/{id}', { params: { path: { id } } })),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['sessions'] }),
  });
  const closeAll = useMutation({
    mutationFn: () => unwrap(personalApi.DELETE('/api/v1/me/sessions')),
    onSuccess: async () => {
      await logout();
      queries.clear();
      router.push(`/${locale}`);
    },
  });
  if (!sessions.data) return null;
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
                className={button('quiet')}
              >
                {t.account.close}
              </button>
            )}
          </li>
        ))}
      </ul>
      {sessions.data.sessions.length > 1 && (
        <button type="button" onClick={() => closeAll.mutate()} className={button('quiet', 'mt-2')}>
          {t.account.closeAll}
        </button>
      )}
    </section>
  );
}
