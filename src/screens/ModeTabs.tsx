/**
 * **The modes, as one row of buttons**: home's and Drive's.
 *
 * Each mode has its colour. The one that is on is filled with it and shows a
 * square — tap it to stop; the others are outlined in theirs and show a
 * triangle — tap one to start it, which stops the one that was on (one game at
 * a time, `robot/games.ts`).
 *
 * **Which modes are offered depends on the accessory pack** (`robot/looks.ts`):
 * its ball and laser make soccer and laser, its rollers roller skating. Without
 * it, the duck walks or goes off on its own.
 */

import { useEffect, useRef, type CSSProperties } from 'react';
import type { Game } from '../robot/games';

/** A mode button: a game, walking (no game on), or roller skating. */
export type ModeKey = Game | 'walk' | 'roller';

export const MODE_LOOK: Record<ModeKey, { label: string; accent: string }> = {
  soccer_auto: { label: 'Soccer', accent: 'var(--lilac)' },
  laser: { label: 'Laser', accent: 'var(--yellow)' },
  walk: { label: 'Walking', accent: '#8d8a9a' },
  autonomous: { label: 'Autonomous', accent: 'var(--orange)' },
  roller: { label: 'Roller', accent: 'var(--cyan)' },
  theremin: { label: 'Sing', accent: 'var(--pink)' },
};

/** Home's modes: walking and the duck on its own; with the pack, its games
 *  and roller skating too. */
export const homeModes = (pack: boolean): ModeKey[] =>
  pack ? ['walk', 'soccer_auto', 'laser', 'autonomous', 'roller'] : ['walk', 'autonomous'];

/** Drive's modes: walking among them, since the sticks steer it. */
export const driveModes = (pack: boolean): ModeKey[] =>
  pack ? ['soccer_auto', 'laser', 'walk', 'autonomous', 'roller'] : ['walk', 'autonomous'];

export type ModeTab = { key: ModeKey; on: boolean; wait?: boolean };

export default function ModeTabs({
  tabs,
  disabled,
  onPick,
  scroll = false,
}: {
  tabs: ModeTab[];
  disabled?: boolean;
  onPick: (tab: ModeTab) => void;
  /** One row that scrolls sideways, the mode that is on first on the left. */
  scroll?: boolean;
}) {
  const row = useRef<HTMLDivElement | null>(null);
  const first = tabs.find((t) => t.on)?.key;
  const shown = scroll && first ? [...tabs.filter((t) => t.on), ...tabs.filter((t) => !t.on)] : tabs;
  // A new mode on comes first: back to the start of the row to show it.
  useEffect(() => {
    if (scroll) row.current?.scrollTo({ left: 0, behavior: 'smooth' });
  }, [scroll, first]);
  return (
    <div ref={row} className={`mode-tabs${scroll ? ' scroll' : ''}`} role="group" aria-label="Mode">
      {shown.map((t) => (
        <button
          key={t.key}
          className={`mode-tab${t.on ? ' on' : ''}`}
          style={{ '--accent': MODE_LOOK[t.key].accent } as CSSProperties}
          aria-pressed={t.on}
          disabled={disabled}
          onClick={() => onPick(t)}
        >
          <span className="mode-square" aria-hidden />
          {t.wait ? '…' : MODE_LOOK[t.key].label}
        </button>
      ))}
    </div>
  );
}

/** The colour of what is on, for the frame round the video. */
export const accentOf = (tabs: ModeTab[], none = 'var(--paper)') => {
  const on = tabs.find((t) => t.on);
  return on ? MODE_LOOK[on.key].accent : none;
};
