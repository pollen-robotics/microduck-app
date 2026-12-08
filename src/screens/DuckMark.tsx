/**
 * The duck's head: the sticker from the app icon and pollen-robotics.com,
 * where the emoji used to be.
 *
 * Two of them, the same head with the beak shut and open (`duck-head-mark`
 * and `duck-head-mark-open` on the site), so the duck can be seen to quack
 * when it does. Decorative — the name beside it says which duck — so it is
 * hidden from screen readers.
 *
 * **The box is the shut head's, whatever the beak does.** The open head is
 * taller (its beak hangs lower), and sized as the box it pushed everything
 * below it down by a few pixels on every quack. Now the open one is drawn at
 * the shut one's scale and hangs out of the box instead (`App.css`).
 *
 * **A duck whose colour was said in setup is drawn in it** (`robot/colours.ts`).
 * Those heads come one per colour, beak already open, so they do not change
 * on a quack; they are fitted inside the same box, so a list mixing colours
 * lines up. Inside a robot's pages the colour comes from `CurrentColour`;
 * a list of ducks passes each one's own.
 *
 * **A duck given a sticker pattern in setup wears it** (`robot/looks.ts`),
 * drawn by `ShellHead`, from `CurrentPattern` inside its pages.
 */

import { createContext, useContext } from 'react';
import closed from '../assets/duck-head.webp';
import open from '../assets/duck-head-open.webp';
import cream from '../assets/duck-head-cream.webp';
import graphite from '../assets/duck-head-graphite.webp';
import lavender from '../assets/duck-head-lavender.webp';
import sky from '../assets/duck-head-sky.webp';
import type { DuckColour } from '../robot/colours';
import type { Pattern } from '../robot/looks';
import ShellHead from './ShellHead';

export const HEADS: Record<DuckColour, string> = { cream, sky, lavender, graphite };

/** The colour of the duck the app is open on, for every head drawn inside it. */
export const CurrentColour = createContext<DuckColour | null>(null);

/** The sticker pattern of the duck the app is open on. */
export const CurrentPattern = createContext<Pattern>('none');

export default function DuckMark({
  big,
  quacking,
  colour,
  pattern,
}: {
  big?: boolean;
  quacking?: boolean;
  /** This duck's colour. Absent: the open duck's, from `CurrentColour`. */
  colour?: DuckColour | null;
  /** This duck's stickers. Absent: the open duck's, from `CurrentPattern`. */
  pattern?: Pattern;
}) {
  const current = useContext(CurrentColour);
  const currentPattern = useContext(CurrentPattern);
  const shell = colour === undefined ? current : colour;
  const stickers = pattern ?? (colour === undefined ? currentPattern : 'none');
  if (shell && stickers !== 'none')
    return (
      <span className={`duck tinted patterned${big ? ' big' : ''}`} aria-hidden>
        <ShellHead colour={shell} pattern={stickers} />
      </span>
    );
  if (shell)
    return (
      <span className={`duck tinted${big ? ' big' : ''}`} aria-hidden>
        <img src={HEADS[shell]} alt="" draggable={false} />
      </span>
    );
  return (
    <span className={`duck${big ? ' big' : ''}`} aria-hidden>
      <img
        src={quacking ? open : closed}
        className={quacking ? 'open' : undefined}
        alt=""
        draggable={false}
      />
    </span>
  );
}
