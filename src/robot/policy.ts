/**
 * What a policy is, in words a screen can show.
 *
 * Shared because two screens need it and for different reasons: "play" decides
 * what a download becomes, and "gaits" names what is in a slot. Keeping one
 * copy is the point — the naming rule below is the kind of thing that drifts
 * into two slightly different answers the moment it is written twice.
 */

import type { Fetched } from './api';

/** Which policy this is, in words worth reading.
 *
 * **The filename does not identify anything.** A fetched policy lands at
 * `<library>/<org>/<name>/<revision>/<file>`, and every microduck policy repo
 * published so far ships one `policy.onnx` — so showing the basename labels
 * every community gait on the robot identically, which is how you end up
 * unable to tell which one is running.
 *
 * The directories above it are the identity, so those are what is shown. A
 * file named something other than `policy.onnx` is kept, because then it is
 * carrying information.
 */
export function describe(path: string): string {
  const parts = path.split('/').filter(Boolean);
  const file = parts.pop() ?? path;
  const tail = parts.slice(-3).join('/');
  if (!tail) return file;
  return file === 'policy.onnx' ? tail : `${tail}/${file}`;
}

/** Where a downloaded policy belongs.
 *
 * **`docs/policy-manifest.md` decides this, and the app was not reading it.**
 * The two axes are `kind` — who ends the policy — and `command.encoding` —
 * what the daemon feeds it. A constant-command policy that ends itself is a
 * *skill*: it is added to the table, asked for by name, and it takes nothing
 * away. A `perpetual` one with no way back is a gait, and a gait is what a
 * slot is for. A `phase` or `posture_flag` policy is neither — the daemon
 * drives those itself, and each has exactly one slot built for it.
 *
 * Offering only the slot, as this screen did, made "try this bow" mean "evict
 * the roulade", which is both destructive and not what the policy is.
 */
export type Destiny =
  | { as: 'skill'; seconds: number | null }
  | { as: 'gait'; why: string }
  | { as: 'driven'; slot: string; why: string };

export function destinyOf(f: Fetched): Destiny {
  switch (f.encoding) {
    case 'phase':
      return {
        as: 'driven',
        slot: 'ground_pick',
        why: 'The robot has to drive this one through a cycle rather than hold a command, so it goes in the slot built for that.',
      };
    case 'posture_flag':
      return {
        as: 'driven',
        slot: 'sitstand',
        why: 'This one is a sit and a stand in one network, which the robot drives from its own flag, so it goes in the slot built for that.',
      };
    default:
      // **A move has an ending**, and this is the rule the playground's
      // `isATrick` added that this file was missing. `roulade` takes a second
      // and finishes. A policy that holds until told otherwise and declares no
      // way to be told — no `duration_s`, no `command.idle`, no `unwind_s` —
      // is a gait: held for a made-up three seconds it runs and hands straight
      // back to whatever the duck was walking with, which is not wrong and is
      // not a move either. Offering "Add it" for one was a mislabel, so it is
      // offered as what it is.
      // **Only when a manifest actually said so.** Plenty of published repos
      // ship a `policy.onnx` and no `manifest.json` at all — the daemon is
      // explicit that this is not a fault, and the shape gate at load is the
      // check that decides. For those, every field below is absent because
      // nobody wrote one down, not because the policy holds forever, and
      // calling such a thing a gait would mislabel a bow. `schema_version`
      // and `kind` are how a read manifest announces itself.
      const said = f.schema_version != null || f.kind != null;
      if (said && !f.duration_s && !f.idle && !f.unwind_s) {
        return {
          as: 'gait',
          why: 'This one keeps going rather than finishing, and says no way to be stopped — so it is a gait to walk with rather than a move to ask for.',
        };
      }
      // A policy that ends itself brings its own length. One that holds until
      // told otherwise but says how to unwind can be held for a while, so
      // somebody has to choose how long.
      return { as: 'skill', seconds: f.duration_s ?? null };
  }
}

/** A name to ask for it by. The repo's, tidied into something `robot.do`
 *  answers to and a child would type — `RemiFabre/microduck-flamingo-cycle`
 *  becomes `flamingo_cycle`. Shown in a field, because the person adding it
 *  is the one who has to remember it. */
export function suggestName(f: Fetched): string {
  const base = f.name ?? f.repo.split('/').pop() ?? 'policy';
  return (
    base
      .toLowerCase()
      .replace(/^microduck[-_]/, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'policy'
  );
}
