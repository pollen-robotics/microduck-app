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

import type { CSSProperties } from 'react';
import type { Game } from '../robot/games';

/** A mode button: a game, walking (no game on), or roller skating. */
export type ModeKey = Game | 'walk' | 'roller';

export const MODE_LOOK: Record<ModeKey, { label: string; accent: string }> = {
  soccer_auto: { label: 'Soccer', accent: 'var(--lilac)' },
  laser: { label: 'Laser', accent: 'var(--yellow)' },
  walk: { label: 'Walking', accent: '#8d8a9a' },
  autonomous: { label: 'Autonomous', accent: 'var(--orange)' },
  roller: { label: 'Roller', accent: '#4b8bff' },
  theremin: { label: 'Sing', accent: 'var(--pink)' },
};

/** Home's modes: with the pack, its games and the duck on its own; without,
 *  only the duck on its own (walking is what it does when none is on). */
export const homeModes = (pack: boolean): Game[] =>
  pack ? ['soccer_auto', 'laser', 'autonomous'] : ['autonomous'];

/** Drive's modes: walking among them, since the sticks steer it. */
export const driveModes = (pack: boolean): ModeKey[] =>
  pack ? ['soccer_auto', 'laser', 'walk', 'autonomous', 'roller'] : ['walk', 'autonomous'];

export type ModeTab = { key: ModeKey; on: boolean; wait?: boolean };

export default function ModeTabs({
  tabs,
  disabled,
  onPick,
}: {
  tabs: ModeTab[];
  disabled?: boolean;
  onPick: (tab: ModeTab) => void;
}) {
  return (
    <div className="mode-tabs" role="group" aria-label="Mode">
      {tabs.map((t) => (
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
