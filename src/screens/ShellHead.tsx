/**
 * A duck's head, big, in its colour and with its sticker pattern on the shell:
 * the hero of setup's last steps.
 *
 * **The stickers are the real ones from the box**, placed by hand on each head
 * (the design's sticker placer) and clipped to the shell by a mask, so none
 * hangs over the beak or the edge. A head without a hand layout falls back to
 * the generic spots, biggest first.
 */

import type { CSSProperties } from 'react';
import type { DuckColour } from '../robot/colours';
import type { Pattern } from '../robot/looks';

import headCream from '../assets/setup/head-cream.webp';
import headSky from '../assets/setup/head-sky.webp';
import headLavender from '../assets/setup/head-lavender.webp';
import headGraphite from '../assets/setup/head-graphite.webp';
import maskCream from '../assets/setup/mask-cream.webp';
import maskSky from '../assets/setup/mask-sky.webp';
import maskLavender from '../assets/setup/mask-lavender.webp';
import maskGraphite from '../assets/setup/mask-graphite.webp';
import swFlames from '../assets/setup/swatch-flames.webp';
import swBolts from '../assets/setup/swatch-bolts.webp';
import swStars from '../assets/setup/swatch-stars.webp';
import swWave from '../assets/setup/swatch-wave.webp';
import swQuack from '../assets/setup/swatch-quack.webp';
import swBanana from '../assets/setup/swatch-banana.webp';

// Every hand-placed sticker, by the asset id the layouts below name.
const STICKERS = import.meta.glob('../assets/setup/stk-*.webp', {
  eager: true,
  import: 'default',
}) as Record<string, string>;
const sticker = (id: string) => STICKERS[`../assets/setup/stk-${id}.webp`];

type Geo = 'right' | 'lavender' | 'graphite';

export const SHELLS: Record<
  DuckColour,
  { geo: Geo; head: string; mask: string; swatch: string; accent: string }
> = {
  cream: { geo: 'right', head: headCream, mask: maskCream, swatch: '#F2E6CC', accent: '#FF7A2F' },
  sky: { geo: 'right', head: headSky, mask: maskSky, swatch: '#92DDF5', accent: '#2FF0E6' },
  lavender: { geo: 'lavender', head: headLavender, mask: maskLavender, swatch: '#C6A5E2', accent: '#8B5CF6' },
  graphite: { geo: 'graphite', head: headGraphite, mask: maskGraphite, swatch: '#4A4A4E', accent: '#FFD23F' },
};

/** The first sticker of each pattern, to show it on its button. */
export const PATTERN_SWATCH: Record<Pattern, string | null> = {
  none: null,
  flames: swFlames,
  bolts: swBolts,
  stars: swStars,
  wave: swWave,
  quack: swQuack,
  banana: swBanana,
};

/** Height over width, which way the beak points, and the beak tip as
 *  fractions of the head — where a quack bubble hangs from. */
export const GEO: Record<Geo, { ratio: number; side: 'left' | 'right'; tip: [number, number] }> = {
  right: { ratio: 473 / 640, side: 'right', tip: [0.91, 0.9] },
  lavender: { ratio: 519 / 640, side: 'left', tip: [0.06, 0.58] },
  graphite: { ratio: 442 / 640, side: 'left', tip: [0.06, 0.78] },
};

/** Head heights in 640-wide head pixels, which the layouts are given in. */
const HEAD_H: Record<Geo, number> = { right: 473, lavender: 519, graphite: 442 };

/** [sticker id, centre x, centre y, width, tilt, optional [skewY, scaleX, scaleY]]
 *  in 640-wide head pixels; the last bends the sticker round the shell. */
type Placed = [string, number, number, number, number, number[]?];

const FRONT: Partial<Record<Pattern, Placed[]>> = {
  flames: [['46797a27', 125, 152, 118, 50]],
  bolts: [
    ['5277623e', 137, 148, 40, 0],
    ['5277623e', 171, 120, 26, 0],
  ],
  wave: [['0dc68737', 142, 126, 108, 0]],
  quack: [['97c34a12', 140, 126, 92, 12, [0, 1, 1.25]]],
  banana: [['0f303057', 133, 132, 88, 0]],
  stars: [
    ['d9f8b304', 142, 134, 84, -20, [0, 1, 1.22]],
    ['871c7dfb', 192, 76, 46, -8, [0, 1, 1.2]],
  ],
};

const HAND: Record<DuckColour, Partial<Record<Pattern, Placed[]>>> = {
  cream: FRONT,
  sky: FRONT,
  lavender: {
    flames: [['2bf434ba', 430, 276, 165, -8]],
    bolts: [['043a6ca1', 423, 254, 129, 0]],
    wave: [['a43e2c94', 410, 287, 126, 0]],
    quack: [['34f361ff', 428, 252, 162, 0]],
    banana: [['0f5978c9', 416, 261, 139, 0]],
    stars: [
      ['9b676f3f', 368, 106, 98, -6, [0, 1, 0.62]],
      ['871c7dfb', 420, 256, 120, 0],
      ['d9f8b304', 540, 214, 60, 0],
    ],
  },
  graphite: {
    flames: [['2bf434ba', 462, 200, 125, -8]],
    bolts: [['43910d37', 466, 200, 128, 0]],
    wave: [['0c660953', 461, 207, 128, 0]],
    quack: [['6d92ee50', 458, 197, 121, 0]],
    banana: [['cd9b0286', 455, 210, 108, 0]],
    stars: [
      ['9b676f3f', 418, 135, 74, -6, [-14, 0.82]],
      ['871c7dfb', 458, 212, 88, 0, [-14, 0.82]],
      ['d9f8b304', 526, 158, 44, 0, [-14, 0.82]],
    ],
  },
};

function placed(colour: DuckColour, pattern: Pattern) {
  const geo = SHELLS[colour].geo;
  const h = HEAD_H[geo];
  return (HAND[colour][pattern] ?? []).map(([id, x, y, w, r, p]) => ({
    src: sticker(id),
    style: {
      left: `${x / 6.4}%`,
      top: `${(y / h) * 100}%`,
      width: `${w / 6.4}%`,
      transform:
        `translate(-50%, -50%) rotate(${r}deg)` +
        (p ? ` skewY(${p[0]}deg) scaleX(${p[1]}) scaleY(${p[2] ?? 1})` : ''),
    } satisfies CSSProperties,
  }));
}

export default function ShellHead({
  colour,
  pattern = 'none',
  width,
  className,
  style,
}: {
  colour: DuckColour;
  pattern?: Pattern;
  /** In pixels. Absent: as tall as its box, at the head's own proportions. */
  width?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const shell = SHELLS[colour];
  const size: CSSProperties =
    width === undefined
      ? { height: '100%', aspectRatio: `640 / ${HEAD_H[shell.geo]}` }
      : { width, height: Math.round(width * GEO[shell.geo].ratio) };
  const stickers = placed(colour, pattern);
  const mask = `url(${shell.mask})`;
  return (
    <div className={`shell-head ${className ?? ''}`} style={{ ...size, ...style }} aria-hidden>
      <img src={shell.head} alt="" draggable={false} />
      {stickers.length > 0 && (
        <span className="shell-stickers" style={{ maskImage: mask, WebkitMaskImage: mask }}>
          {stickers.map((s, i) => (
            <img key={i} src={s.src} alt="" draggable={false} style={s.style} />
          ))}
        </span>
      )}
    </div>
  );
}
