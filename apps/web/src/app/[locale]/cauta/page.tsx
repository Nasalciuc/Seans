import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Search } from '@/features/search/search';
import { describe, openPage, type PageParams } from '@/shared/lib/page';

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const { locale, t } = await openPage(props);
  return { ...describe(locale, '/cauta', { title: t.search.title }), robots: { index: false } };
}

export default async function SearchPage(props: PageParams) {
  const { t } = await openPage(props);
  return (
    <div className="grid gap-6 pt-8 lg:pt-12">
      <h1 className="font-display text-2xl font-extrabold tracking-[-0.03em]">{t.search.title}</h1>
      <Suspense>
        <Search />
      </Suspense>
    </div>
  );
}
