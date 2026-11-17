/**
 * **One game at a time**, the way an NFC mode tag does it.
 *
 * On the robot, laser chase, soccer, the duck on its own and the theremin are
 * separate switches on top of whatever it is doing, and only laser and soccer
 * switch each other off (`robotd`). So a screen that sent each tap as it came
 * could leave the duck chasing a dot *and* wandering on its own *and* holding
 * a theremin — three things fighting over one beak and two legs, and a row of
 * lit tiles nobody could read. A mode tag (`nfc/src/modes.rs`) is "the mode
 * the robot is then in, not something added to the last one", and so is a
 * tap here: the game that was on goes off first.
 *
 * The light is not a game. It is an LED, and stays whatever it was.
 */

import type { ModeNow, PlayMode, RobotState } from './api';
import { modeIsOn } from './api';

export type Game = 'laser' | 'soccer_auto' | 'autonomous' | 'theremin';

export const GAMES: Game[] = ['laser', 'soccer_auto', 'autonomous', 'theremin'];

/**
 * The game it is playing, by `robot.mode`. **The duck on its own wins**: it
 * turns the laser and the ball on by itself when it feels like it
 * (`docs/design/autonomous.md`), and what somebody switched on was it, not
 * them. Soccer by hand (the pad's) shows as soccer, so it can be stopped.
 */
export function gameOf(now: ModeNow | null): Game | null {
  if (!now) return null;
  if (now.autonomous) return 'autonomous';
  if (now.soccer?.active) return 'soccer_auto';
  if (now.laser) return 'laser';
  if (now.theremin) return 'theremin';
  return null;
}

/** The same, from the video connection's `robot.state` stream. */
export function gameOfState(state: RobotState | null): Game | null {
  if (!state) return null;
  if (modeIsOn(state, 'autonomous')) return 'autonomous';
  if (modeIsOn(state, 'soccer') || modeIsOn(state, 'soccer_auto')) return 'soccer_auto';
  if (modeIsOn(state, 'laser')) return 'laser';
  if (modeIsOn(state, 'theremin')) return 'theremin';
  return null;
}

/**
 * The same, for a robot that cannot say which game is on (a `btd` older than
 * v67 refuses `robot.mode`): every other game off, then `want` on. Each off
 * is idempotent, so the ones that were already off cost a call and nothing
 * else — where going by this phone's memory left on whatever another screen,
 * a tag, the pad or a boot-time `[autonomous] enabled` had switched on.
 */
export function switchesBlind(want: Game): { mode: PlayMode; on: boolean }[] {
  return [
    ...GAMES.filter((g) => g !== want).map((g) => ({ mode: g as PlayMode, on: false })),
    { mode: want, on: true },
  ];
}

/** What to send to make `want` the only game (`null`: none), in order. */
export function switches(current: Game | null, want: Game | null): { mode: PlayMode; on: boolean }[] {
  const out: { mode: PlayMode; on: boolean }[] = [];
  if (current && current !== want) out.push({ mode: current, on: false });
  if (want && want !== current) out.push({ mode: want, on: true });
  return out;
}
