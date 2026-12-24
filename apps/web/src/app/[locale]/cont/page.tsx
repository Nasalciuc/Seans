import type { Metadata } from 'next';
import { Account } from '@/features/account/account';
import { describe, openPage, type PageParams } from '@/shared/lib/page';

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const { locale, t } = await openPage(props);
  return { ...describe(locale, '/cont', t.account), robots: { index: false } };
}

export default async function AccountPage(props: PageParams) {
  const { t } = await openPage(props);
  return (
    <div className="grid gap-8 pt-8 lg:pt-12">
      <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em]">{t.account.title}</h1>
      <Account />
    </div>
  );
}
