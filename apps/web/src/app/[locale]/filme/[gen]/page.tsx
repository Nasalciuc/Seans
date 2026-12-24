import type { Metadata } from 'next';
import { Catalogue } from '@/features/catalogue/catalogue';
import { getGenres } from '@/shared/api/server';
import { describe, openPage, type PageParams } from '@/shared/lib/page';
import { fill } from '@/shared/lib/text';

type Props = PageParams<{ gen: string }>;

export const revalidate = 30;
export const generateStaticParams = () => [];

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { locale, gen, t } = await openPage(props);
  const { genres } = await getGenres(locale);
  const genre = genres.find(({ slug }) => slug === gen)?.name ?? '';
  return describe(locale, `/filme/${gen}`, { title: fill(t.films.genreTitle, { genre }) });
}

export default async function GenrePage(props: Props) {
  const { locale, gen, t } = await openPage(props);
  return <Catalogue genre={gen} locale={locale} t={t} />;
}
