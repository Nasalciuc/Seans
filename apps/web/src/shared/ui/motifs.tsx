import type { ReactNode } from 'react';

/**
 * The drawings on posters: a few flat shapes in the film's own three colours, on a sheet of
 * 200 by 300. The title covers the lower part, so the action stays in the upper two thirds.
 */
const ink = 'var(--art-ink)';
const accent = 'var(--art-accent)';
const paper = 'var(--art-paper)';

const LIT = [2, 5, 8, 11, 12, 19, 22, 24];

const wave = (y: number) => `M-10 ${y}q17.5-17 35 0t35 0t35 0t35 0t35 0t35 0t35 0`;

const drawings: Record<string, ReactNode> = {
  rails: (
    <>
      <circle cx="158" cy="46" r="66" fill={accent} />
      <g stroke={ink} fill="none">
        <path d="M-10 88 210 52M-10 100 210 72" strokeWidth="2" opacity=".6" />
        <path d="M-6 300 92 138M150 300 106 138" strokeWidth="5" opacity=".28" />
        <path
          d="M72 172h42M58 196h64M40 226h94M18 262h126"
          strokeWidth="6"
          opacity=".16"
          strokeLinecap="round"
        />
      </g>
    </>
  ),
  slash: (
    <>
      <path d="M-20 168 220 58v34L-20 202z" fill={accent} />
      <path d="M-20 216 220 106v6L-20 222z" fill={accent} opacity=".45" />
      <circle cx="46" cy="52" r="15" fill={ink} opacity=".9" />
    </>
  ),
  arch: (
    <>
      <path d="M44 184V94a56 56 0 0 1 112 0v90z" fill={accent} />
      <path d="M74 184v-84a26 26 0 0 1 52 0v84z" fill={paper} />
      <path d="M74 184 34 214h92l0-30z" fill={ink} opacity=".12" />
      <path d="M12 184h176" stroke={ink} strokeWidth="3" />
    </>
  ),
  peaks: (
    <>
      <path d="M84 196 152 78l74 118z" fill={accent} opacity=".55" />
      <path d="M-24 196 62 46l88 150z" fill={accent} />
      <path d="M62 46 38 88l13 9 10-10 12 12 13-10z" fill={ink} />
      <g fill={ink} opacity=".7">
        <circle cx="132" cy="42" r="3" />
        <circle cx="168" cy="26" r="2.4" />
        <circle cx="178" cy="62" r="3" />
        <circle cx="20" cy="30" r="2.4" />
      </g>
    </>
  ),
  beam: (
    <>
      <path d="M58 82 220 6v138z" fill={accent} opacity=".9" />
      <path d="M46 82-20 58v48z" fill={accent} opacity=".45" />
      <path d="M36 206 43 98h18l7 108z" fill={ink} />
      <path d="M39 160h26l1 14H38zM42 122h20l1 14H41z" fill={paper} opacity=".55" />
      <path d="M40 72h24v26H40zM52 56l16 16H36z" fill={ink} />
      <circle cx="52" cy="84" r="7" fill={accent} />
    </>
  ),
  bridge: (
    <>
      <g fill="none" stroke={accent} strokeWidth="11">
        <path d="M-20 156a40 40 0 0 1 80 0M60 156a40 40 0 0 1 80 0M140 156a40 40 0 0 1 80 0" />
      </g>
      <path d="M-10 104h220v9H-10z" fill={ink} />
      <path d="M58 104h4V74h-4zM138 104h4V74h-4z" fill={ink} />
      <path d={wave(182)} fill="none" stroke={ink} strokeWidth="4" opacity=".35" />
      <path d={wave(200)} fill="none" stroke={ink} strokeWidth="4" opacity=".2" />
    </>
  ),
  grid: (
    <g>
      {Array.from({ length: 25 }, (_, cell) => (
        <rect
          key={cell}
          x={15 + (cell % 5) * 36}
          y={16 + Math.floor(cell / 5) * 36}
          width="26"
          height="26"
          rx="4"
          fill={LIT.includes(cell) ? accent : ink}
          opacity={LIT.includes(cell) ? 1 : 0.13}
        />
      ))}
    </g>
  ),
  orbit: (
    <>
      <g fill="none" stroke={ink} strokeWidth="2" opacity=".45">
        <circle cx="118" cy="98" r="44" />
        <circle cx="118" cy="98" r="74" />
        <circle cx="118" cy="98" r="106" />
      </g>
      <circle cx="118" cy="98" r="22" fill={accent} />
      <circle cx="80" cy="76" r="8" fill={ink} />
      <circle cx="178" cy="142" r="13" fill={accent} />
      <circle cx="50" cy="180" r="6" fill={ink} />
    </>
  ),
  moon: (
    <>
      <path d="M124 146A66 66 0 1 1 124 30a54 54 0 1 0 0 116z" fill={accent} />
      <g fill={ink}>
        <circle cx="150" cy="56" r="3" />
        <circle cx="172" cy="98" r="4" />
        <circle cx="140" cy="112" r="2.4" />
        <circle cx="178" cy="34" r="2.4" />
        <circle cx="156" cy="158" r="3" />
      </g>
    </>
  ),
  window: (
    <>
      <path d="M62 26h84v116H62z" fill={accent} />
      <path d="M102 26h5v116h-5zM62 80h84v5H62z" fill={paper} />
      <path d="M54 142h100v6H54z" fill={ink} />
      <path d="M62 172h84l44 66H20z" fill={accent} opacity=".22" />
    </>
  ),
  sun: (
    <>
      <circle cx="146" cy="62" r="78" fill={accent} />
      <circle cx="146" cy="62" r="100" fill="none" stroke={accent} strokeWidth="3" opacity=".5" />
      <circle cx="146" cy="62" r="124" fill="none" stroke={accent} strokeWidth="2" opacity=".28" />
    </>
  ),
  gears: (
    <>
      <circle
        cx="74"
        cy="84"
        r="54"
        fill="none"
        stroke={accent}
        strokeWidth="16"
        strokeDasharray="14.1 14.1"
      />
      <circle cx="74" cy="84" r="46" fill={accent} />
      <circle cx="74" cy="84" r="15" fill={paper} />
      <circle
        cx="152"
        cy="142"
        r="34"
        fill="none"
        stroke={ink}
        strokeWidth="12"
        strokeDasharray="10.7 10.7"
        opacity=".85"
      />
      <circle cx="152" cy="142" r="28" fill={ink} opacity=".85" />
      <circle cx="152" cy="142" r="9" fill={paper} />
    </>
  ),
  waves: (
    <g fill="none" strokeWidth="8">
      <path d={wave(48)} stroke={ink} opacity=".25" />
      <path d={wave(76)} stroke={accent} />
      <path d={wave(104)} stroke={ink} opacity=".45" />
      <path d={wave(132)} stroke={accent} opacity=".75" />
      <path d={wave(160)} stroke={ink} opacity=".25" />
      <path d="M92 76V30h16v46M100 8v22M90 18h20" stroke={ink} strokeWidth="6" />
    </g>
  ),
  letter: (
    <g transform="rotate(-9 100 104)">
      <path d="M32 50h136v98H32z" fill={ink} />
      <path d="m32 50 68 58 68-58" fill="none" stroke={paper} strokeWidth="5" />
      <circle cx="140" cy="124" r="17" fill={accent} />
      <path d="M44 126h48M44 136h32" stroke={paper} strokeWidth="4" />
    </g>
  ),
  hills: (
    <>
      <circle cx="146" cy="54" r="26" fill={accent} />
      <ellipse cx="164" cy="214" rx="130" ry="86" fill={ink} opacity=".22" />
      <ellipse cx="36" cy="212" rx="112" ry="78" fill={ink} opacity=".34" />
      <path d="M52 140v-24a5 5 0 0 1 10 0v24zM68 140v-28a5 5 0 0 1 10 0v28z" fill={ink} />
      <ellipse cx="65" cy="146" rx="15" ry="13" fill={ink} />
    </>
  ),
  spiral: (
    <path
      d="M100 96a8 8 0 0 1 16 0a18 18 0 0 1-36 0a28 28 0 0 1 56 0a38 38 0 0 1-76 0a48 48 0 0 1 96 0a58 58 0 0 1-116 0a68 68 0 0 1 136 0a78 78 0 0 1-156 0"
      fill="none"
      stroke={accent}
      strokeWidth="7"
      strokeLinecap="round"
    />
  ),
  leaf: (
    <g transform="rotate(16 100 110)">
      <path d="M100 196C28 160 36 66 100 22c64 44 72 138 0 174z" fill={accent} />
      <path
        d="M100 48v170M100 86l28-22M100 86 72 64M100 116l34-26M100 116 66 90M100 146l28-20M100 146l-28-20"
        fill="none"
        stroke={paper}
        strokeWidth="4"
        strokeLinecap="round"
      />
    </g>
  ),
};

export function Motif({ name }: { name: string }) {
  return (
    <svg
      viewBox="0 0 200 300"
      preserveAspectRatio="xMidYMin slice"
      aria-hidden="true"
      className="absolute inset-0 size-full"
    >
      {Object.hasOwn(drawings, name) ? drawings[name] : drawings.sun}
    </svg>
  );
}
