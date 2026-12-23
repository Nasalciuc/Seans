import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import type { MyFilmState } from '../src/shared/api/types';
import { keepMyFilm, myFilmKey } from '../src/shared/lib/use-my-film';

it('an answer from before a change does not undo it', async () => {
  const server: MyFilmState = { vote: null, inWatchlist: false, review: null };
  const answers: (() => void)[] = [];
  const queries = new QueryClient();
  const queryKey = myFilmKey('ana', 'f');
  const page = new QueryObserver(queries, {
    queryKey,
    queryFn: () => {
      const state = { ...server };
      return new Promise<MyFilmState>((resolve) => answers.push(() => resolve(state)));
    },
  });
  const leave = page.subscribe(() => {});

  // The first answer is on its way when a vote is given and saved.
  server.vote = 9;
  const kept = keepMyFilm(queries, 'ana', 'f', { vote: 9 });
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  for (const arrive of answers) arrive();
  await kept;
  expect(page.getCurrentResult().data?.vote).toBe(9);

  // The same when something was known already: it is right at once, without asking.
  void page.refetch();
  server.inWatchlist = true;
  await keepMyFilm(queries, 'ana', 'f', { inWatchlist: true });
  answers.at(-1)?.();
  await Promise.resolve();
  expect(page.getCurrentResult().data).toEqual({ vote: 9, inWatchlist: true, review: null });
  leave();
});
