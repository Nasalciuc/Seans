'use client';

import { useMutation } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { publicApi } from '@/shared/api/browser';
import { ApiError, unwrap } from '@/shared/api/error';
import { logIn } from '@/shared/api/session';
import { returnPath } from '@/shared/lib/login-link';
import { fill, plural } from '@/shared/lib/text';
import { useNow } from '@/shared/lib/use-now';
import { useAccount } from '@/shared/lib/use-session';
import { button, field } from '@/shared/ui/button';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';

const CODE_LENGTH = 6;
const LOOKS_LIKE_EMAIL = /^\S+@\S+\.\S{2,}$/;

interface Challenge {
  id: string;
  email: string;
  /** In seconds, like the clock of the page. */
  resendAt: number;
}

export function Login() {
  const { locale, t } = useI18n();
  const router = useRouter();
  const from = useSearchParams().get('dupa');
  const isHere = Boolean(useAccount());
  const [email, setEmail] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);

  // Whoever is logged in has nothing to type here: they came for what is behind the login. The
  // link that leads here can be pressed before the page has found out who is there.
  useEffect(() => {
    if (isHere && !challenge) router.replace(returnPath(locale, from ?? `/${locale}/cont`));
  }, [isHere, challenge, router, locale, from]);

  const send = useMutation({
    mutationFn: (address: string) => {
      if (!LOOKS_LIKE_EMAIL.test(address)) {
        throw new ApiError(400, 'invalid_request', { field: 'email' });
      }
      return unwrap(publicApi.POST('/api/v1/auth/otp', { body: { email: address, locale } }));
    },
  });
  const askForCode = (address: string) =>
    send.mutate(address, {
      // Here, not above: this one is forgotten after `reset`, when another address is typed.
      onSuccess: ({ challengeId, resendAfterSeconds }) =>
        setChallenge({
          id: challengeId,
          email: address,
          resendAt: Math.floor(Date.now() / 1000) + resendAfterSeconds,
        }),
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    askForCode(email.trim());
  };
  // What was wrong with another address is not about this one, however late it turns out.
  const problem = send.variables === email.trim() ? send.error : null;

  if (challenge) {
    return (
      <Code
        key={challenge.id}
        challenge={challenge}
        onResend={() => askForCode(challenge.email)}
        isResending={send.isPending}
        resendError={send.error}
        onOtherEmail={() => {
          send.reset();
          setChallenge(null);
        }}
      />
    );
  }
  return (
    <form onSubmit={submit} noValidate className="grid gap-5">
      <p className="text-muted">{t.login.intro}</p>
      <div className="grid gap-2">
        <label htmlFor="email" className="font-semibold">
          {t.login.email}
        </label>
        <input
          id="email"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          required
          // biome-ignore lint/a11y/noAutofocus: the only field on the page
          autoFocus
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={problem !== null}
          aria-describedby="email-problema"
          className={field}
        />
        <FieldProblem id="email-problema" error={problem} />
      </div>
      <button type="submit" disabled={send.isPending} className={button('primary', 'w-full')}>
        {t.login.send}
      </button>
    </form>
  );
}

function Code({
  challenge,
  onResend,
  isResending,
  resendError,
  onOtherEmail,
}: {
  challenge: Challenge;
  onResend: () => void;
  isResending: boolean;
  resendError: Error | null;
  onOtherEmail: () => void;
}) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const goTo = returnPath(locale, useSearchParams().get('dupa'));
  const input = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const wait = challenge.resendAt - (useNow() ?? 0);

  const verify = useMutation({
    mutationFn: (value: string) => {
      const body = { challengeId: challenge.id, code: value };
      return logIn(() => unwrap(publicApi.POST('/api/v1/auth/verify', { body })));
    },
    onError: () => setCode(''),
  });
  // One thing at a time: another code or address makes this one worthless, and a right one leads
  // away.
  const isBusy = verify.isPending || isResending;
  useEffect(() => {
    if (!isBusy) input.current?.focus();
  }, [isBusy]);

  const change = (value: string) => {
    const digits = value.replace(/\D/g, '').slice(0, CODE_LENGTH);
    setCode(digits);
    // The last digit is the button.
    if (digits.length !== CODE_LENGTH || isBusy) return;
    // Here, not above: whoever has left the page in the meantime is not moved.
    verify.mutate(digits, { onSuccess: () => router.replace(goTo) });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        change(code);
      }}
      className="grid gap-5"
    >
      <p className="text-muted wrap-anywhere">{fill(t.login.sent, { email: challenge.email })}</p>
      <div className="@container grid gap-2">
        <label htmlFor="cod" className="font-semibold">
          {t.login.code}
        </label>
        {/* One real field under six flaps: pasting, autofill and screen readers all work. */}
        <div className="relative w-fit rounded-ticket has-focus-visible:outline-3 has-focus-visible:outline-offset-6 has-focus-visible:outline-accent">
          <span aria-hidden="true" className="flex gap-1.5 text-[min(2rem,9.9cqw)]">
            {Array.from({ length: CODE_LENGTH }, (_, i) => (
              <span key={i} className="flap">
                <span key={code[i] ?? 'blank'} className={code[i] ? 'flap-turn' : 'opacity-30'}>
                  {code[i] ?? '-'}
                </span>
              </span>
            ))}
          </span>
          <input
            ref={input}
            id="cod"
            name="cod"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            disabled={isBusy}
            onChange={(event) => change(event.target.value)}
            aria-invalid={verify.isError}
            aria-describedby="cod-problema"
            className="absolute inset-0 size-full opacity-0"
          />
        </div>
        {/* Of the last thing that was tried: each of the two makes the other's problem old. */}
        <FieldProblem id="cod-problema" error={isBusy ? null : (verify.error ?? resendError)} />
      </div>
      <div className="flex flex-wrap gap-x-6">
        <button
          type="button"
          onClick={() => {
            verify.reset();
            onResend();
          }}
          disabled={wait > 0 || isBusy}
          className={button('quiet', 'tabular-nums')}
        >
          {wait > 0 ? plural(locale, wait, t.login.resendIn) : t.login.resend}
        </button>
        <button type="button" onClick={onOtherEmail} disabled={isBusy} className={button('quiet')}>
          {t.login.otherEmail}
        </button>
      </div>
    </form>
  );
}

function FieldProblem({ id, error }: { id: string; error: Error | null }) {
  const { locale, t } = useI18n();
  return (
    <p id={id} aria-live="assertive" className="min-h-6 text-sm">
      {error && errorText(error, t, locale)}
    </p>
  );
}
