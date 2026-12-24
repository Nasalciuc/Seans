'use client';

import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { personalApi, publicApi } from '@/shared/api/browser';
import { unwrap } from '@/shared/api/error';
import type { Review, ReviewPage } from '@/shared/api/types';
import { loginLink } from '@/shared/lib/login-link';
import { SHARED_COPY_MS } from '@/shared/lib/ratings';
import { plural } from '@/shared/lib/text';
import { formatDate } from '@/shared/lib/time';
import { keepMyFilm, myFilmKey, useMyFilm } from '@/shared/lib/use-my-film';
import { useAccount } from '@/shared/lib/use-session';
import { button, field } from '@/shared/ui/button';
import { errorText } from '@/shared/ui/error-text';
import { useI18n } from '@/shared/ui/i18n';
import { Problem } from '@/shared/ui/problem';

const SHORTEST = 20;
const LONGEST = 4000;
const reviewsKey = (filmId: string) => ['reviews', filmId];

/** `first` is null if the page was made without them, because the service did not answer. */
export function Reviews({
  filmId,
  first,
  madeAt,
}: {
  filmId: string;
  first: ReviewPage | null;
  madeAt: number;
}) {
  const { t } = useI18n();
  const account = useAccount();
  const reviews = useInfiniteQuery({
    queryKey: reviewsKey(filmId),
    queryFn: ({ pageParam }) =>
      unwrap(
        publicApi.GET('/api/v1/films/{id}/reviews', {
          params: { path: { id: filmId }, query: { cursor: pageParam } },
        }),
      ),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor,
    ...(first && {
      initialData: { pages: [first], pageParams: [''] },
      initialDataUpdatedAt: madeAt,
    }),
    // Old ones are read again when the film is opened. Later, the list would move under the eyes
    // of a reader.
    refetchOnWindowFocus: false,
  });
  const list = reviews.data?.pages.flatMap((page) => page.reviews);

  return (
    <div className="grid gap-10 lg:grid-cols-[1fr_20rem] lg:gap-16">
      <div className="order-2 lg:order-1">
        <p role="status" className="text-muted">
          {list?.length === 0 && t.reviews.empty}
        </p>
        <ul aria-busy={reviews.isPending} className="grid gap-8">
          {list?.map((review) => (
            <ReviewItem key={review.id} review={review} />
          ))}
        </ul>
        {reviews.isError && <TryAgain error={reviews.error} again={reviews.refetch} />}
        {reviews.hasNextPage && (
          <button
            type="button"
            onClick={() => reviews.fetchNextPage()}
            disabled={reviews.isFetchingNextPage}
            className={button('plain', 'mt-8')}
          >
            {t.reviews.more}
          </button>
        )}
      </div>
      <div className="order-1 lg:order-2">
        {/* What one person began to write is not for the next one. */}
        <MyReview key={account} filmId={filmId} />
      </div>
    </div>
  );
}

function ReviewItem({ review }: { review: Review }) {
  const { locale, t } = useI18n();
  return (
    <li className="grid grid-cols-[3.25rem_1fr] gap-x-4">
      <span
        aria-hidden="true"
        className="grid h-13 place-items-center rounded-t-xl rounded-b-field bg-surface font-display font-semibold tabular-nums"
      >
        {review.vote ?? '–'}
      </span>
      {/* People also write words longer than the screen. */}
      <div className="grid gap-1 wrap-anywhere">
        <p>
          <span className="font-semibold">{review.author ?? t.reviews.anonymous}</span>
          {review.vote !== null && <span className="sr-only">, {review.vote} / 10</span>}
          <time dateTime={review.createdAt} className="block text-sm text-muted">
            {formatDate(locale, review.createdAt)}
          </time>
        </p>
        <p className="max-w-[68ch] whitespace-pre-line">{review.body}</p>
      </div>
    </li>
  );
}

function TryAgain({ error, again }: { error: Error; again: () => unknown }) {
  const { t } = useI18n();
  return (
    <div className="grid justify-items-start gap-3">
      <Problem error={error} />
      <button type="button" onClick={() => again()} className={button('plain')}>
        {t.errors.retry}
      </button>
    </div>
  );
}

function MyReview({ filmId }: { filmId: string }) {
  const { locale, t } = useI18n();
  const path = usePathname();
  const queries = useQueryClient();
  const account = useAccount();
  const formId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [published, setPublished] = useState(false);
  const api = personalApi(account);
  const params = { params: { path: { id: filmId } } };

  const { data, error, refetch } = useMyFilm(filmId);
  const known = data?.review !== undefined;
  const mine = data?.review?.body;

  const save = useMutation({
    mutationFn: (body: string | null) =>
      body === null
        ? unwrap(api.DELETE('/api/v1/films/{id}/review', params))
        : unwrap(api.PUT('/api/v1/films/{id}/review', { ...params, body: { body } })),
    onSuccess: async (_, body) => {
      const review = { body: body?.trim() ?? '', updatedAt: new Date().toISOString() };
      await keepMyFilm(queries, account, filmId, { review: body === null ? null : review });
      setDraft(null);
      setPublished(body !== null);
      await queries.invalidateQueries({ queryKey: myFilmKey(account, filmId) });
      const refresh = () => queries.invalidateQueries({ queryKey: reviewsKey(filmId) });
      await refresh();
      // That may have been the copy of a CDN, from before the change.
      setTimeout(refresh, SHARED_COPY_MS);
    },
  });

  if (account === null) {
    return (
      <Link href={loginLink(locale, path)} prefetch={false} className={button('plain')}>
        {t.reviews.loginFirst}
      </Link>
    );
  }
  if (error && !known) return <TryAgain error={error} again={refetch} />;
  // Before we know, the place is kept and nothing is promised.
  if (!known) return <div className="h-12" />;

  if (draft === null) {
    return (
      <div className="grid justify-items-start gap-3">
        {mine && (
          <>
            <h3 className="font-semibold">{t.reviews.yours}</h3>
            <p className="whitespace-pre-line text-muted wrap-anywhere">{mine}</p>
          </>
        )}
        <button type="button" onClick={() => setDraft(mine ?? '')} className={button('plain')}>
          {mine ? t.reviews.edit : t.reviews.write}
        </button>
        {published && (
          <p role="status" className="text-sm">
            {t.reviews.published}
          </p>
        )}
      </div>
    );
  }

  const missing = SHORTEST - draft.trim().length;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (missing <= 0) save.mutate(draft);
  };
  return (
    <form onSubmit={submit}>
      {/* While one change is on its way there is no second one: they could arrive in any order. */}
      <fieldset disabled={save.isPending} className="grid gap-3">
        <label htmlFor={formId} className="font-semibold">
          {t.reviews.yours}
        </label>
        <textarea
          id={formId}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t.reviews.placeholder}
          maxLength={LONGEST}
          rows={7}
          className={`${field} py-3`}
        />
        <p className="min-h-6 text-sm text-muted" aria-live="polite">
          {draft && missing > 0 && plural(locale, missing, t.reviews.tooShort)}
          {save.error && errorText(save.error, t, locale)}
        </p>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <button type="submit" disabled={missing > 0} className={button('primary')}>
            {mine ? t.reviews.update : t.reviews.publish}
          </button>
          <button type="button" onClick={() => setDraft(null)} className={button('quiet')}>
            {t.reviews.cancel}
          </button>
          {mine && (
            <button type="button" onClick={() => save.mutate(null)} className={button('quiet')}>
              {t.reviews.remove}
            </button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
