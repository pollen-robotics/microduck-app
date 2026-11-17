/**
 * A move under way, for any screen with move tiles: which one, how long is
 * left, and the stop.
 *
 * Lifted out of `Play.tsx` so the home screen and the moves screen agree on
 * what a running tile is. The reasoning stays with it:
 *
 * - **`robot.do` accepts and returns.** The 50 Hz stream that knows exactly
 *   when a move ends is the wrong thing to open over Bluetooth for a number
 *   this small, so the countdown is kept here from the skill's own duration.
 * - **A little past its own length.** The walk back to the home pose is part
 *   of what somebody might want to interrupt; a stop offered a second too long
 *   costs nothing, a stop withdrawn a second too early is the problem.
 * - **The stop is never disabled and never a toggle.** It says `on: false`, so
 *   pressing it just after a move finished cannot set the robot driving again.
 */

import { useEffect, useRef, useState } from 'react';
import { robotDo, stopDriving, type Intent } from './api';

export type Moves = {
  /** The move under way, as far as this screen knows. */
  running: string | null;
  /** Seconds left of it. */
  left: number | null;
  /** The stop has been pressed and the robot has not answered yet. */
  stopping: boolean;
  /** Ask for a move. Resolves to the robot's answer; throws what the call threw. */
  ask: (name: string, seconds: number | null | undefined) => Promise<Intent>;
  /** Stop it, now. Resolves to the robot's answer; throws what the call threw. */
  stop: () => Promise<Intent>;
};

export function useMoves(): Moves {
  const [running, setRunning] = useState<string | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [stopping, setStopping] = useState(false);
  const over = useRef<number | null>(null);
  const tick = useRef<number | null>(null);

  function clearClocks() {
    if (over.current !== null) clearTimeout(over.current);
    if (tick.current !== null) clearInterval(tick.current);
    over.current = null;
    tick.current = null;
  }

  /** It is over, as far as this screen knows. */
  function done() {
    clearClocks();
    setRunning(null);
    setLeft(null);
  }

  // Leaving the screen must not leave a timer holding a reference to it.
  useEffect(() => clearClocks, []);

  function underway(name: string, seconds: number | null | undefined) {
    const total = seconds ?? 5;
    done();
    setRunning(name);
    setLeft(total);
    tick.current = window.setInterval(
      () => setLeft((was) => (was === null ? null : Math.max(0, was - 0.5))),
      500,
    );
    over.current = window.setTimeout(done, (total + 1.5) * 1000);
  }

  async function ask(name: string, seconds: number | null | undefined): Promise<Intent> {
    const reply = await robotDo(name);
    if (reply.accepted) underway(name, seconds);
    return reply;
  }

  async function stop(): Promise<Intent> {
    // The clock stops now; the tile does not. It stays the stop, saying so,
    // until the robot has answered — a button that reverted the instant it
    // was pressed would leave somebody wondering whether the tap registered.
    clearClocks();
    setLeft(null);
    setStopping(true);
    try {
      return await stopDriving();
    } finally {
      setStopping(false);
      setRunning(null);
    }
  }

  return { running, left, stopping, ask, stop };
}
