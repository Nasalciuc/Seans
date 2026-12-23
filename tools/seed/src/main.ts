import { createGrpcClient } from '@seans/common/grpc';
import { CatalogServiceService, FilmKind } from '@seans/contracts/catalog';
import { RatingServiceService } from '@seans/contracts/rating';
import { UsersServiceService } from '@seans/contracts/users';
import { accountOf, admin, hash } from './accounts.ts';
import { films, reviews, type SeedFilm } from './films.ts';

/**
 * Fills the site through the services' own contracts, as a person would. Running it again
 * changes nothing except the programme, which moves to start today.
 */

const TIME_ZONE = 'Europe/Chisinau';
const PARALLEL = 50;

const catalog = createGrpcClient(
  CatalogServiceService,
  process.env.CATALOG_URL ?? '127.0.0.1:50053',
);
const rating = createGrpcClient(RatingServiceService, process.env.RATING_URL ?? '127.0.0.1:50054');
const users = createGrpcClient(UsersServiceService, process.env.USERS_URL ?? '127.0.0.1:50052');

/** "2026-12-24 20:00:00", as a clock in Chișinău shows it. */
const chisinau = new Intl.DateTimeFormat('sv-SE', {
  timeZone: TIME_ZONE,
  dateStyle: 'short',
  timeStyle: 'medium',
});

function releaseAt([days, time]: [number, string]): Date {
  // Days of the calendar, not blocks of 24 hours: twice a year one of them is longer or shorter.
  const today = Date.parse(chisinau.format(Date.now()).slice(0, 10));
  const day = new Date(today + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // Take the time as if it were UTC, then see how far off a clock in Chișinău would be.
  const guess = new Date(`${day}T${time}:00Z`);
  const shown = new Date(`${chisinau.format(guess).replace(' ', 'T')}Z`);
  return new Date(2 * guess.getTime() - shown.getTime());
}

/** Votes around the wished average: most of them close to it, a few far away. */
function voteOf(slug: string, average: number, voter: number): number {
  const h = hash(`${slug}/${voter}`);
  const random = (at: number) => Number.parseInt(h.slice(at, at + 8), 16) / 0xffffffff;
  const bell = random(0) + random(8) + random(16) - 1.5;
  const vote = average + 0.1 + bell * 2.9;
  // What would be above 10 comes back down, or half the audience would have given a 10.
  return Math.max(1, Math.round(vote > 10.2 ? 19.6 - vote : vote));
}

async function inParallel<T>(items: T[], work: (item: T) => Promise<unknown>): Promise<void> {
  const queue = items.values();
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (const item of queue) await work(item);
    }),
  );
}

async function saveFilm(film: SeedFilm): Promise<string> {
  const [background, ink, accent, motif] = film.art;
  const { filmId } = await catalog.upsertFilm(
    {
      slug: film.slug,
      originalTitle: film.original,
      year: film.year,
      durationMin: film.minutes,
      kind: film.series ? FilmKind.SERIES : FilmKind.FILM,
      genres: film.genres,
      translations: (['ro', 'ru'] as const).map((locale) => {
        const [title, tagline, overview] = film[locale];
        return { locale, title, tagline, overview };
      }),
      credits: [
        ...film.director.map((person) => ({ person, role: 'director' })),
        ...(film.cast ?? []).map(([person, character]) => ({ person, role: 'actor', character })),
      ],
      externalRatings: [],
      art: { background, ink, accent, motif },
      openLicence: film.open ?? false,
      trailerYoutubeId: film.video,
    },
    { identity: admin },
  );
  await catalog.publishFilm(
    { filmId, releaseAt: film.release && releaseAt(film.release) },
    { identity: admin },
  );
  return filmId;
}

const ids = new Map<string, string>();
for (const film of films) ids.set(film.slug, await saveFilm(film));
const idOf = (slug: string) => {
  const id = ids.get(slug);
  if (!id) throw new Error(`There is no film called ${slug}`);
  return id;
};
console.log(`${films.length} films`);

const votes = films.flatMap(({ slug, votes: [count, average] = [0, 0] }) =>
  Array.from({ length: count }, (_, voter) => ({
    filmId: idOf(slug),
    value: voteOf(slug, average, voter),
    identity: accountOf(`voter ${voter}`),
  })),
);
await inParallel(votes, ({ identity, ...vote }) => rating.putVote(vote, { identity }));
console.log(`${votes.length} votes`);

for (const { film, author, vote, body } of reviews) {
  const identity = accountOf(author);
  const filmId = idOf(film);
  await users.updateMe({ displayName: author }, { identity });
  await rating.putVote({ filmId, value: vote }, { identity });
  await rating.putReview({ filmId, body }, { identity });
}
console.log(`${reviews.length} reviews`);

for (const client of [catalog, rating, users]) client.close();
