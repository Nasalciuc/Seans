import type { Metadata } from 'next';
import { Watchlist } from '@/features/watchlist/watchlist';
import { describe, openPage, type PageParams } from '@/shared/lib/page';

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const { locale, t } = await openPage(props);
  return { ...describe(locale, '/lista', t.watchlist), robots: { index: false } };
}

export default async function WatchlistPage(props: PageParams) {
  const { t } = await openPage(props);
  return (
    <div className="grid gap-8 pt-8 lg:pt-12">
      <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em]">
        {t.watchlist.title}
      </h1>
      <Watchlist />
    </div>
  );
}
