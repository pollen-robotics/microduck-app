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
      // A policy that ends itself brings its own length. One that holds until
      // told otherwise has none, so somebody has to choose — the manifest's
      // unwind is how long it needs to get back, not how long to run it.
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
