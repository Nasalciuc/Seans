import type { Metadata } from 'next';
import { Catalogue } from '@/features/catalogue/catalogue';
import { describe, openPage, type PageParams } from '@/shared/lib/page';

export const revalidate = 30;

export async function generateMetadata(props: PageParams): Promise<Metadata> {
  const { locale, t } = await openPage(props);
  return describe(locale, '/filme', { title: t.films.title, description: t.films.description });
}

export default async function FilmsPage(props: PageParams) {
  const { locale, t } = await openPage(props);
  return <Catalogue locale={locale} t={t} />;
}
