import { readFileSync } from 'node:fs';
import { createGrpcClient } from '@seans/common/grpc';
import { CatalogServiceService } from '@seans/contracts/catalog';
import { admin } from './accounts.ts';

/**
 * Brings the best known films from TMDB, 500 unless told otherwise. It needs a free token in
 * `.secrets/tmdb_token`. Running it again updates the films it already brought.
 */

const API = process.env.TMDB_API_URL ?? 'https://api.themoviedb.org/3';
const TOKEN_FILE = process.env.TMDB_TOKEN_FILE ?? '../../.secrets/tmdb_token';
/** What TMDB puts on one page. The catalogue asks for the films one by one, so it is enough. */
const BATCH = 20;

const wanted = Number(process.argv[2] ?? 500);
const token = readFileSync(TOKEN_FILE, 'utf8').trim();
if (!token) {
  console.error(
    'No TMDB token. Get the "API Read Access Token" from themoviedb.org (Settings, API), put it ' +
      'in .secrets/tmdb_token and restart the catalogue.',
  );
  process.exit(1);
}

async function bestKnown(page: number): Promise<number[]> {
  const url = `${API}/discover/movie?sort_by=vote_count.desc&include_adult=false&page=${page}`;
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`TMDB answered ${response.status}`);
  const { results } = (await response.json()) as { results: { id: number }[] };
  return results.map((film) => film.id);
}

const catalog = createGrpcClient(
  CatalogServiceService,
  process.env.CATALOG_URL ?? '127.0.0.1:50053',
);
let imported = 0;
for (let page = 1; imported < wanted; page++) {
  const tmdbIds = (await bestKnown(page)).slice(0, wanted - imported);
  if (tmdbIds.length === 0) break;
  const options = { identity: admin, deadlineMs: BATCH * 5000 };
  const { results } = await catalog.importFromTmdb({ tmdbIds }, options);
  for (const { tmdbId, filmId, error } of results) {
    if (!filmId) {
      console.warn(`${tmdbId} left out: ${error}`);
      continue;
    }
    await catalog.publishFilm({ filmId, releaseAt: undefined }, { identity: admin });
    imported += 1;
  }
  // One of them can be incomplete there. If all are left out, the reason is here.
  if (imported === 0) {
    console.error('Not one film could be imported. After a new token, restart the catalogue.');
    process.exit(1);
  }
  console.log(`${imported} films`);
}
catalog.close();
