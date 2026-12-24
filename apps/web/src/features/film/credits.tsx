import type { Locale, Messages } from '@/i18n';
import type { FilmDetails } from '@/shared/api/types';
import { fill, plural } from '@/shared/lib/text';

export function Credits({ film, locale, t }: { film: FilmDetails; locale: Locale; t: Messages }) {
  const directors = film.credits.filter((credit) => credit.role === 'director');
  const cast = film.credits.filter((credit) => credit.role === 'actor');
  return (
    <dl className="grid grid-cols-1 gap-x-10 gap-y-5 sm:grid-cols-[minmax(0,auto)_minmax(0,1fr)]">
      {directors.length > 0 && (
        <div>
          <dt className="text-sm text-muted">
            {plural(locale, directors.length, t.film.director)}
          </dt>
          {directors.map((credit) => (
            <dd key={credit.person} className="font-semibold">
              {credit.person}
            </dd>
          ))}
        </div>
      )}
      {cast.length > 0 && (
        <div>
          <dt className="text-sm text-muted">{t.film.cast}</dt>
          {cast.map((credit) => (
            <dd key={credit.person}>
              <span className="font-semibold">{credit.person}</span>
              {credit.character && (
                <span className="text-muted">, {fill(t.film.as, { name: credit.character })}</span>
              )}
            </dd>
          ))}
        </div>
      )}
    </dl>
  );
}
