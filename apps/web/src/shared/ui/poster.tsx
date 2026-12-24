import clsx from 'clsx';
import type { CSSProperties, ReactNode } from 'react';
import type { Film } from '../api/types';
import { Motif } from './motifs';
import { widestWord } from './title-width';

/** Of the poster's width: the room for the title, and the largest letters we use. */
const ROOM = 85;
const LARGEST = 15;

const FALLBACK = [
  { background: '#27445C', ink: '#F2F6F8', accent: '#F0A93B', motif: 'sun' },
  { background: '#5A2333', ink: '#F7E3D0', accent: '#E9A6A6', motif: 'slash' },
  { background: '#2E5D4B', ink: '#F6F7EA', accent: '#F2D06B', motif: 'orbit' },
  { background: '#E9DCC3', ink: '#2B2118', accent: '#C4573A', motif: 'arch' },
];

type Props = Pick<Film, 'title' | 'slug' | 'posterUrl' | 'art'> & {
  /** In a corner, in small letters. */
  children?: ReactNode;
  /** The first posters on a page load at once; the others when they come into view. */
  eager?: boolean;
  className?: string;
};

/** The film's poster: the real one if we have it, otherwise one set in type. */
export function Poster({ title, slug, posterUrl, art, children, eager = false, className }: Props) {
  if (posterUrl) {
    return (
      <div className={clsx('@container relative aspect-2/3 w-full bg-line', className)}>
        <img
          src={posterUrl}
          alt=""
          width={500}
          height={750}
          loading={eager ? 'eager' : 'lazy'}
          className="size-full object-cover"
        />
        {children && (
          // On a picture of any colour the letters need a ground of their own.
          <p className="absolute top-0 left-0 rounded-br-field bg-(--flap) px-[4cqw] py-[2.5cqw] text-[4.6cqw] leading-tight text-(--flap-ink)">
            {children}
          </p>
        )}
      </div>
    );
  }

  const { background, ink, accent, motif } = art ?? pick(slug);
  const size = Math.min(LARGEST, ROOM / widestWord(title.toUpperCase()));
  const colours = {
    '--art-paper': background,
    '--art-ink': ink,
    '--art-accent': accent,
  } as CSSProperties;

  return (
    <div
      style={colours}
      className={clsx(
        '@container relative isolate flex aspect-2/3 w-full flex-col justify-end overflow-hidden',
        // A picture, so high contrast does not take its colours away.
        'bg-(--art-paper) text-(--art-ink) forced-color-adjust-none',
        className,
      )}
    >
      <Motif name={motif} />
      {children && (
        <div className="absolute top-[6cqw] left-[7cqw] max-w-[36cqw] text-[4.6cqw] leading-tight">
          {children}
        </div>
      )}
      {/* Every place that shows a poster also says the title in words. */}
      <span
        aria-hidden="true"
        style={{ fontSize: `${size.toFixed(2)}cqw` }}
        className="relative p-[7cqw] font-display leading-[1.04] font-extrabold uppercase [font-kerning:none]"
      >
        {title}
      </span>
    </div>
  );
}

function pick(slug: string) {
  const sum = [...slug].reduce((total, letter) => total + letter.charCodeAt(0), 0);
  return FALLBACK[sum % FALLBACK.length] as (typeof FALLBACK)[number];
}
