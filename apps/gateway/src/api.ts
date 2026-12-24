import { z } from 'zod';

/**
 * The public shape of the API. These schemas check requests, type the answers and become the
 * OpenAPI document from which the web client is generated.
 */

const dateTime = z.iso.datetime();

// What comes from outside, without the character 0 and the year 0: Postgres refuses both.
const givenText = z.string().refine((text) => !text.includes('\0'));
const givenDateTime = dateTime.refine((date) => !date.startsWith('0000'));

export const localeQuery = z.enum(['ro', 'ru']).default('ro');
export const slugParam = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const idParam = z.uuid();
const cursorQuery = z.string().max(200).default('');

/* --------------------------------------------------------------- films -- */

export const genreSchema = z.object({ slug: z.string(), name: z.string() }).meta({ id: 'Genre' });

export const genreCountSchema = genreSchema
  .extend({ filmCount: z.int() })
  .meta({ id: 'GenreCount' });

export const filmSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    title: z.string(),
    year: z.int(),
    durationMin: z.int(),
    kind: z.enum(['film', 'series']),
    genres: z.array(genreSchema),
    rating: z.object({ votes: z.int(), average: z.number(), weighted: z.number() }),
    releaseAt: dateTime.nullable(),
    posterUrl: z.url().nullable(),
    art: z
      .object({
        background: z.string(),
        ink: z.string(),
        accent: z.string(),
        motif: z.string(),
      })
      .nullable(),
    openLicence: z.boolean(),
  })
  .meta({ id: 'Film' });

export const filmDetailsSchema = filmSchema
  .extend({
    originalTitle: z.string(),
    tagline: z.string(),
    overview: z.string(),
    credits: z.array(
      z.object({ person: z.string(), role: z.string(), character: z.string().nullable() }),
    ),
    externalRatings: z.array(z.object({ source: z.string(), value: z.number(), votes: z.int() })),
    trailerYoutubeId: z.string().nullable(),
    /** How many people gave 1, 2, … 10. Null when the rating service does not answer. */
    histogram: z.array(z.int()).length(10).nullable(),
  })
  .meta({ id: 'FilmDetails' });

export const filmListSchema = z.object({ films: z.array(filmSchema) }).meta({ id: 'FilmList' });

export const filmPageSchema = filmListSchema
  .extend({ nextCursor: z.string().nullable() })
  .meta({ id: 'FilmPage' });

export const genreListSchema = z
  .object({ genres: z.array(genreCountSchema) })
  .meta({ id: 'GenreList' });

export const listFilmsQuery = z.object({
  locale: localeQuery,
  genre: slugParam.optional(),
  kind: z.enum(['film', 'series']).optional(),
  upcoming: z.stringbool().default(false),
  sort: z.enum(['rating', 'year', 'recent']).default('rating'),
  limit: z.coerce.number().int().min(1).max(60).default(24),
  cursor: cursorQuery,
});

export const programmeQuery = z
  .object({ locale: localeQuery, from: givenDateTime, to: givenDateTime })
  .refine(({ from, to }) => {
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    return days > 0 && days <= 62;
  }, 'the window must be between 0 and 62 days');

export const searchQuery = z.object({
  locale: localeQuery,
  // Two letters match half the catalogue and cost the most.
  q: givenText.trim().min(3).max(80),
});

/* -------------------------------------------------------------- people -- */

export const sendOtpBody = z.object({ email: z.email().max(254), locale: localeQuery });

export const otpSentSchema = z
  .object({
    challengeId: z.string(),
    expiresInSeconds: z.int(),
    resendAfterSeconds: z.int(),
  })
  .meta({ id: 'OtpSent' });

export const verifyOtpBody = z.object({
  challengeId: z.string().max(64),
  code: z.string().regex(/^\d{6}$/),
});

export const loginSchema = z
  .object({
    accessToken: z.string(),
    expiresAt: dateTime,
    /** The mark of the account, as in the cookie that pages can read. */
    account: z.string(),
    isNewAccount: z.boolean(),
  })
  .meta({ id: 'Login' });

export const meSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    role: z.enum(['user', 'admin']),
    displayName: z.string(),
    locale: z.enum(['ro', 'ru']),
  })
  .meta({ id: 'Me' });

export const updateMeBody = z.object({
  // Which letters and signs a name can have is decided by users.
  displayName: z.string().normalize('NFC').trim().min(2).max(40).optional(),
  locale: z.enum(['ro', 'ru']).optional(),
});

export const sessionListSchema = z
  .object({
    sessions: z.array(
      z.object({
        id: z.uuid(),
        userAgent: z.string(),
        createdAt: dateTime,
        lastSeenAt: dateTime,
        isCurrent: z.boolean(),
      }),
    ),
  })
  .meta({ id: 'SessionList' });

/* ------------------------------------------------- votes, reviews, list -- */

export const voteBody = z.object({ value: z.int().min(1).max(10) });

export const voteSavedSchema = z
  .object({
    /** The vote is saved now and joins the average at this moment: the account is very new. */
    countsAt: dateTime.nullable(),
  })
  .meta({ id: 'VoteSaved' });

export const reviewBody = z.object({ body: givenText.trim().min(20).max(4000) });

export const reviewSchema = z
  .object({
    id: z.uuid(),
    author: z.string().nullable(),
    body: z.string(),
    vote: z.int().nullable(),
    createdAt: dateTime,
    updatedAt: dateTime,
  })
  .meta({ id: 'Review' });

export const reviewPageSchema = z
  .object({ reviews: z.array(reviewSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'ReviewPage' });

export const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
  cursor: cursorQuery,
});

export const myFilmStateSchema = z
  .object({
    vote: z.int().nullable(),
    inWatchlist: z.boolean(),
    review: z.object({ body: z.string(), updatedAt: dateTime }).nullable(),
  })
  .meta({ id: 'MyFilmState' });

/* --------------------------------------------------------------- admin -- */

export const importBody = z.object({ tmdbIds: z.array(z.int32().positive()).min(1).max(20) });

export const importResultSchema = z
  .object({
    results: z.array(
      z.object({ tmdbId: z.int(), filmId: z.uuid().nullable(), error: z.string().nullable() }),
    ),
  })
  .meta({ id: 'ImportResult' });

export const publishBody = z.object({ releaseAt: givenDateTime.nullable().default(null) });
