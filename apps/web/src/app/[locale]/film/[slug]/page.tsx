import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Credits } from '@/features/film/credits';
import { Player } from '@/features/film/player';
import { RatingPanel } from '@/features/film/rating-panel';
import { Reviews } from '@/features/film/reviews';
import { WatchlistButton } from '@/features/watchlist/watchlist-button';
import type { Locale } from '@/i18n';
import { ApiError } from '@/shared/api/error';
import { getFilm, getReviews } from '@/shared/api/server';
import type { FilmDetails } from '@/shared/api/types';
import { describe, openPage, type PageParams } from '@/shared/lib/page';
import { fill, formatDuration, formatNumber, formatRating, genreInText } from '@/shared/lib/text';
import { formatDay, formatTime } from '@/shared/lib/time';
import { Countdown } from '@/shared/ui/countdown';
import { Poster } from '@/shared/ui/poster';
import { widestWord } from '@/shared/ui/title-width';

type Props = PageParams<{ slug: string }>;

export const revalidate = 30;
export const generateStaticParams = () => [];

async function findFilm(locale: Locale, slug: string): Promise<FilmDetails> {
  try {
    return await getFilm(locale, slug);
  } catch (error) {
    // 400: the address cannot be a film. For the visitor it is the same thing.
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { locale, slug } = await openPage(props);
  const film = await findFilm(locale, slug);
  return describe(locale, `/film/${slug}`, {
    title: `${film.title} (${film.year})`,
    description: film.overview || film.tagline,
  });
}

export default async function FilmPage(props: Props) {
  const { locale, slug, t } = await openPage(props);
  const film = await findFilm(locale, slug);
  const reviews = await getReviews(film.id).catch(() => null);
  // The first to come after a quiet night gets the page as it was. The browser must know its age.
  const madeAt = Date.now();
  const upcoming = film.releaseAt !== null && new Date(film.releaseAt) > new Date();
  const genres = film.genres.map((genre) => genreInText(locale, genre.name)).join(', ');

  return (
    <article className="pt-6 lg:pt-12">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: structuredData(film) }}
      />
      <div className="grid grid-cols-1 gap-x-14 gap-y-10 md:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        <div className="mx-auto w-full max-w-60 self-start sm:max-w-72 md:sticky md:top-8 md:max-w-none">
          <div className="overflow-hidden rounded-ticket">
            <Poster {...film} eager />
          </div>
        </div>

        <div className="grid grid-cols-1 content-start gap-7">
          <header className="@container grid grid-cols-1 gap-3">
            <h1
              // Smaller, if that is what its longest word needs to stay in one piece.
              style={{
                fontSize: `clamp(1.5rem, ${100 / widestWord(film.title)}cqw, clamp(2rem, 5vw, 3.75rem))`,
              }}
              className="font-display leading-[1.02] font-extrabold tracking-[-0.03em]"
            >
              {film.title}
            </h1>
            <p className="text-lg text-muted">
              {film.year}, {formatDuration(locale, film.durationMin)}, {genres}
              {film.kind === 'series' && ` (${t.film.series})`}
            </p>
            {film.originalTitle !== film.title && (
              <p className="text-sm text-muted">
                {fill(t.film.original, { title: film.originalTitle })}
              </p>
            )}
          </header>

          {film.tagline && <p className="font-display text-lg font-semibold">{film.tagline}</p>}
          <p className="max-w-[64ch] text-lg">{film.overview}</p>

          {upcoming && film.releaseAt && (
            <div className="grid gap-4 border-y border-line py-6">
              <p className="text-lg font-semibold">
                {fill(t.film.releases, {
                  date: formatDay(locale, film.releaseAt),
                  time: formatTime(locale, film.releaseAt),
                })}
              </p>
              <Countdown to={film.releaseAt} />
              <p className="text-muted">{t.film.opensLater}</p>
            </div>
          )}

          <WatchlistButton filmId={film.id} />
          {!upcoming && <RatingPanel film={film} madeAt={madeAt} />}

          {film.externalRatings.length > 0 && (
            <p className="text-sm text-muted">
              {film.externalRatings
                .map(({ source, value, votes }) =>
                  fill(t.film.external, {
                    source: source.toUpperCase(),
                    value: formatRating(locale, value),
                    votes: formatNumber(locale, votes),
                  }),
                )
                .join('. ')}
            </p>
          )}
          <Credits film={film} locale={locale} t={t} />
        </div>
      </div>

      {film.trailerYoutubeId && (
        <section aria-labelledby="video" className="pt-16">
          <h2 id="video" className="mb-5 font-display text-xl font-semibold">
            {film.openLicence ? t.film.wholeFilm : t.film.trailer}
          </h2>
          <Player
            youtubeId={film.trailerYoutubeId}
            title={film.title}
            whole={film.openLicence}
            art={film.art}
          />
          {film.openLicence && <p className="pt-3 text-sm text-muted">{t.film.openLicence}</p>}
        </section>
      )}

      {!upcoming && (
        <section aria-labelledby="recenzii" className="pt-16">
          <h2 id="recenzii" className="mb-6 font-display text-xl font-semibold">
            {t.film.reviews}
          </h2>
          <Reviews filmId={film.id} first={reviews} madeAt={madeAt} />
        </section>
      )}
    </article>
  );
}

/** What search engines show under the link: the year, the director, the rating. */
function structuredData(film: FilmDetails): string {
  const data = {
    '@context': 'https://schema.org',
    '@type': film.kind === 'series' ? 'TVSeries' : 'Movie',
    name: film.title,
    alternateName: film.originalTitle,
    description: film.overview,
    dateCreated: String(film.year),
    genre: film.genres.map((genre) => genre.name),
    duration: `PT${film.durationMin}M`,
    director: film.credits
      .filter((credit) => credit.role === 'director')
      .map((credit) => ({ '@type': 'Person', name: credit.person })),
    ...(film.rating.votes > 0 && {
      aggregateRating: {
        '@type': 'AggregateRating',
        ratingValue: film.rating.average.toFixed(1),
        ratingCount: film.rating.votes,
        bestRating: 10,
        worstRating: 1,
      },
    }),
  };
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
