'use client';

import { type CSSProperties, useState } from 'react';
import { useI18n } from '@/shared/ui/i18n';
import { PlayIcon } from '@/shared/ui/icons';
import { Motif } from '@/shared/ui/motifs';

interface Props {
  youtubeId: string;
  title: string;
  whole: boolean;
  art: { background: string; ink: string; accent: string; motif: string } | null;
}

/** YouTube's own player, asked for only when someone wants to watch: until then, no cookies. */
export function Player({ youtubeId, title, whole, art }: Props) {
  const { t } = useI18n();
  const [playing, setPlaying] = useState(false);
  if (playing) {
    return (
      <iframe
        src={`https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0`}
        title={title}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        className="aspect-video w-full rounded-ticket bg-black"
      />
    );
  }
  const colours = {
    '--art-paper': art?.background ?? '#1b1612',
    '--art-ink': art?.ink ?? '#f4eee3',
    '--art-accent': art?.accent ?? 'var(--accent)',
  } as CSSProperties;
  return (
    <button
      type="button"
      onClick={() => setPlaying(true)}
      style={colours}
      className="group relative isolate grid aspect-video w-full place-items-center overflow-hidden rounded-ticket bg-(--art-paper) text-(--art-ink)"
    >
      <Motif name={art?.motif ?? 'sun'} />
      <span className="absolute inset-0 bg-(--art-paper) opacity-45 transition-opacity duration-200 group-hover:opacity-25" />
      <span className="relative grid justify-items-center gap-2">
        <span className="inline-flex min-h-14 items-center gap-3 rounded-full bg-(--art-ink) px-7 text-lg font-semibold text-(--art-paper)">
          <PlayIcon />
          {whole ? t.player.play : t.player.playTrailer}
        </span>
        <span className="text-sm">{t.player.from}</span>
      </span>
    </button>
  );
}
