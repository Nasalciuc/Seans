import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Login } from '@/features/auth/login';
import { describe, openPage, type PageParams } from '@/shared/lib/page';

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const { locale, t } = await openPage(props);
  return { ...describe(locale, '/intra', t.login), robots: { index: false } };
}

export default async function LoginPage(props: PageParams) {
  const { t } = await openPage(props);
  return (
    // Another ticket: this one has your name on it.
    <div className="mx-auto grid max-w-md pt-6 lg:pt-14">
      <div className="ticket-top rounded-t-ticket bg-ink px-7 pt-9 pb-8 text-bg [--notch:13px]">
        <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em]">{t.login.title}</h1>
      </div>
      <div className="ticket-stub min-h-72 rounded-b-ticket bg-surface px-7 pt-8 pb-8 [--notch:13px]">
        <Suspense>
          <Login />
        </Suspense>
      </div>
    </div>
  );
}
