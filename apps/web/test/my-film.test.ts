import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { beforeEach, expect, it, vi } from 'vitest';
import type { MyFilmState } from '../src/shared/api/types';
import { keepMyFilm, mine, myFilmKey } from '../src/shared/lib/use-my-film';

const page = { cookie: '' };
vi.stubGlobal('document', page);
beforeEach(() => {
  page.cookie = 'seans_session=ana';
});

/** A page that shows what this person thinks of a film. The answers arrive when the test says so. */
function openPage(server: MyFilmState) {
  const answers: { arrive: () => void; fail: () => void }[] = [];
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const observer = new QueryObserver<Partial<MyFilmState>>(queries, {
    queryKey: myFilmKey('ana', 'f'),
    queryFn: () => {
      const state = { ...server };
      return new Promise((resolve, reject) =>
        answers.push({ arrive: () => resolve(state), fail: () => reject(new Error('busy')) }),
      );
    },
  });
  observer.subscribe(() => {});
  return { queries, answers, observer, shown: () => observer.getCurrentResult().data };
}
const nothing: MyFilmState = { vote: null, inWatchlist: false, review: null };

it('an answer from before a change does not undo it', async () => {
  const server = { ...nothing };
  const { queries, answers, observer, shown } = openPage(server);
  server.vote = 9;
  await keepMyFilm(queries, 'ana', 'f', { vote: 9 });
  answers[0]?.arrive();
  await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false));
  // The rest is not known yet, and nobody pretends that it is.
  expect(shown()).toEqual({ vote: 9 });

  const again = queries.invalidateQueries({ queryKey: mine('ana', 'film') });
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1]?.arrive();
  await again;
  expect(shown()).toEqual({ ...nothing, vote: 9 });
});

it('what was saved stays on the page even if nothing else can be read', async () => {
  const { queries, answers, observer, shown } = openPage({ ...nothing });
  await keepMyFilm(queries, 'ana', 'f', { inWatchlist: true });
  const again = queries.invalidateQueries({ queryKey: mine('ana', 'film') });
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1]?.fail();
  await again;
  expect(observer.getCurrentResult().isError).toBe(true);
  expect(shown()).toEqual({ inWatchlist: true });
});

it('nothing is kept of somebody who has left in the meantime', async () => {
  const queries = new QueryClient();
  const saving = keepMyFilm(queries, 'ana', 'f', { vote: 9 });
  page.cookie = 'seans_session=ion';
  await saving;
  expect(queries.getQueryCache().getAll()).toEqual([]);
});
