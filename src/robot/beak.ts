/**
 * **The beak opens with a sound from the app**, as it does with the pad's.
 *
 * `robot.sound` only plays the sound: on the pad, the triggers open the mouth
 * beside it (`robot.mouth`). So a quack sent from the app opens the beak too,
 * for about as long as a sound lasts, then shuts it — twice, since nothing on
 * the robot shuts a mouth left open.
 *
 * Only over the video's datachannel: `btd` keeps the mouth off Bluetooth with
 * the rest of teleop. With no video up (no wifi, or asleep) the duck still
 * quacks, beak shut.
 */

import { mouthLine } from './api';
import { sendIfLive } from './video';

/** How long it stays open: about a quack. */
const OPEN_MS = 450;
/** How wide: most of the way, as a trigger pressed hard. */
const WIDE = 0.9;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function flapBeak(ip: string | null | undefined) {
  if (!ip) return;
  try {
    const [open, shut] = await Promise.all([mouthLine(WIDE), mouthLine(0)]);
    if (!sendIfLive(ip, open)) return;
    await wait(OPEN_MS);
    sendIfLive(ip, shut);
    await wait(150);
    sendIfLive(ip, shut);
  } catch {
    // No beak this time; the sound went anyway.
  }
}
