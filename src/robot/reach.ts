/**
 * Why this phone cannot reach a duck, worked out from what the phone itself
 * saw — and what the person can do about it before anyone else has to.
 *
 * **Three things to go on**, all on this side of the radio: whether the sweep
 * could run at all (Bluetooth off, or the app not allowed to use it), whether
 * it heard the duck, and how one attempt to connect failed. Each points at a
 * different fix, and most of them are the person's to make: switch it on,
 * close the app on the other phone, forget a pairing the duck no longer has.
 *
 * **Read from the sentences the Rust side already writes** (`say.rs`,
 * `session.rs`, `link.rs`), and from the radio's own words kept as their
 * detail. A sentence nobody here recognises is `unknown`, which says so and
 * offers the report rather than guessing.
 */

import { isPinError } from './api';

export type Cause =
  /** The sweep could not run: Bluetooth off, or not allowed. */
  | 'bluetooth'
  /** The sweep ran and did not hear the duck. */
  | 'not-seen'
  /** Heard, but would not take a connection: something else holds it. */
  | 'held'
  /** This phone keeps a pairing the duck has lost: reflashed or reset. */
  | 'stale-bond'
  /** Its PIN or setup code was refused. */
  | 'code'
  /** Its software is older than this app talks to. */
  | 'too-old'
  /** None of the above. */
  | 'unknown';

/** What the phone saw, as the report carries it (`DuckReport['phone']`). */
export type PhoneSide = {
  /** Which duck, from this phone's own list; `null` when none was picked. */
  duck: { name: string; serial: string | null } | null;
  /** The link when help was asked for. */
  link: 'up' | 'connecting' | 'down';
  /** The sweep's error, when it could not run. */
  scan_error: string | null;
  /** What the sweep heard of the duck: `null` when it did not, or never looked. */
  seen: { rssi: number | null; serves_us: boolean; bonded: boolean; connected: boolean; on_wifi: boolean } | null;
  /** The sweep heard it busy: something else is connected to it. */
  in_use: boolean;
  /** How the one attempt to connect failed, if it was made and did. */
  connect_error: string | null;
  /** What this app concluded from the three. */
  cause: Cause | null;
};

export function causeOf(side: Pick<PhoneSide, 'scan_error' | 'seen' | 'in_use' | 'connect_error'>): Cause {
  if (side.scan_error) return 'bluetooth';
  if (side.in_use) return 'held';
  if (!side.seen) return 'not-seen';
  const e = side.connect_error ?? '';
  if (isPinError(e)) return 'code';
  // CoreBluetooth's words for a bond one side has dropped; Android's too.
  if (/encrypt|pairing information|peer removed|insufficient (encryption|authentication)/i.test(e))
    return 'stale-bond';
  if (/too old|speaks API v/i.test(e)) return 'too-old';
  // `say::link` and `say::timeout`: it was there, and would not talk.
  if (/Bluetooth connection|did not answer|timed out|not connectable/i.test(e)) return 'held';
  return 'unknown';
}

/** Where the phone's own Bluetooth settings are, in its words. */
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent);

/** What to tell the person: a headline and the steps, gentlest first. */
export function adviceFor(cause: Cause, name: string): { title: string; steps: string[] } {
  switch (cause) {
    case 'bluetooth':
      return {
        title: 'This phone cannot use Bluetooth right now',
        steps: [
          'Turn Bluetooth on.',
          IOS
            ? 'Allow microduck to use it: Settings → microduck → Bluetooth.'
            : 'Allow microduck to find nearby devices: Settings → Apps → microduck → Permissions.',
        ],
      };
    case 'not-seen':
      return {
        title: `${name} is not showing up`,
        steps: [
          'Check it is switched on. If it does not wake up, charge it for a while and try again.',
          'Bring the phone close to it, within a few metres.',
          'Switch it off and on again, wait a minute for it to start, then try again.',
        ],
      };
    case 'held':
      return {
        title: `${name} is there, but will not let this phone in`,
        steps: [
          'Something else is probably connected to it. Close microduck on any other phone or tablet, and quit duckctl on a computer.',
          'Then try again, with the phone close to it.',
          'If nothing else is connected, switch it off and on again, wait a minute, and try again.',
        ],
      };
    case 'stale-bond':
      return {
        title: `This phone remembers an old pairing with ${name}`,
        steps: [
          IOS
            ? `In Settings → Bluetooth, tap ⓘ next to ${name} and choose Forget This Device.`
            : `In Settings → Connected devices, open ${name} and choose Forget.`,
          'Come back here and try again. It happens after a duck is reset or reinstalled.',
        ],
      };
    case 'code':
      return {
        title: `${name} did not accept this phone's code`,
        steps: [
          'Go back to My ducks and tap it: it will ask for its code.',
          'Scan the QR code on its label, with the phone close to it.',
        ],
      };
    case 'too-old':
      return {
        title: `${name}'s software is too old for this app`,
        steps: [
          'It needs updating from a computer, with duckctl: duckctl os apply.',
          'If you have no computer at hand, send us a report and we will help.',
        ],
      };
    case 'unknown':
      return {
        title: `Could not reach ${name}`,
        steps: [
          'Switch it off and on again, wait a minute, and try again with the phone close to it.',
          'If it still does not work, send us a report: it says what this phone saw.',
        ],
      };
  }
}
