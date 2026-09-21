/**
 * What the robot walks with, and whether its set is current.
 *
 * **Behind a door, because it is not what the app is for.** Which policy is in
 * which slot and whether the official set has a newer version are answers
 * somebody debugging a robot wants. They used to be stacked in the same scroll
 * as the buttons a child presses to make the duck hop, which made a screen
 * where nothing was obviously the point.
 *
 * Two facts this screen owes the person reading it.
 *
 * A load that fails keeps the controller that was running. The failure mode is
 * "nothing happened", not a gaitless robot on the floor — which is what makes
 * trying one a reasonable thing to offer rather than a dare.
 *
 * And it **persists**. `robotd` writes the slot into its config before it
 * queues the swap, so a gait chosen here is the gait the robot boots into.
 * That is deliberate, and it is why "put it all back" is a button rather than
 * a paragraph: the protocol spells dropping every override as one call with no
 * parameters, so the undo for an afternoon of experimenting is one tap.
 *
 * **And nothing here may believe a change happened because it was accepted.**
 * `robot.loadPolicy` writes config and then queues the swap for the control
 * loop, which republishes the slots once it has performed it — a second or
 * two, and a walk home. A read taken straight afterwards truthfully reports
 * the old file, which is exactly the "it said it worked and nothing changed"
 * this screen used to show. `settle` waits for it.
 */

import { useEffect, useState } from 'react';
import {
  policyCheck,
  policyInstall,
  resetAllPolicies,
  resetSlot,
  robotPolicies,
  type Installed,
  type Policies,
  type PolicyCheck,
} from '../robot/api';
import { describe } from '../robot/policy';

export default function Gaits() {
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [official, setOfficial] = useState<PolicyCheck | null>(null);
  const [installed, setInstalled] = useState<Installed | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The robot's own words about a change it would not make. */
  const [said, setSaid] = useState<string | null>(null);

  /** Re-read the slots. **It does not clear the error**: every one of these
   *  follows an action that cleared it before starting, and clearing it again
   *  here wiped the reason a frame after it appeared. */
  async function refresh() {
    setBusy('reading');
    try {
      setPolicies(await robotPolicies());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function run<T>(what: string, job: () => Promise<T>): Promise<T | null> {
    setBusy(what);
    setError(null);
    try {
      return await job();
    } catch (e) {
      setError(String(e));
      return null;
    } finally {
      setBusy(null);
    }
  }

  /** Re-read until the swap the loop queued has actually happened. */
  async function settle(done: (p: Policies) => boolean) {
    setBusy('waiting on the robot');
    try {
      for (let tries = 0; tries < 10; tries += 1) {
        const now = await robotPolicies();
        setPolicies(now);
        if (done(now) || now.change_error) return;
        await new Promise((wake) => setTimeout(wake, 400));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Put one slot back to the mode's default, or every one of them. */
  async function putBack(slot?: string) {
    setBusy('resetting');
    setError(null);
    setSaid(null);
    try {
      const reply = await (slot ? resetSlot(slot) : resetAllPolicies());
      if (!reply.accepted) {
        setSaid(reply.reason ?? 'the robot did not put it back');
        return;
      }
      await settle((now) =>
        slot
          ? !now.slots.some((k) => k.slot === slot && k.overridden)
          : !now.slots.some((k) => k.overridden),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Install the official set, then ask again what is installed.
   *
   * The check that produced the button is stale the moment the install
   * succeeds, and a button still offering to install the version the robot now
   * has is indistinguishable from one that did nothing.
   */
  async function installOfficial() {
    const done = await run('installing', () => policyInstall());
    if (!done) return;
    setInstalled(done);
    const again = await run('checking', policyCheck);
    if (again) setOfficial(again);
    await refresh();
  }

  return (
    <>
      <h2>what it walks with</h2>
      {policies && (
        <p className="robot">
          <strong>{policies.mode}</strong>
          {!policies.enabled && ' · the control loop is not running'}
        </p>
      )}
      {/* **A change the robot could not make.** A slot's own failure is on the
          slot; this is for the ones that name none — a reload, a whole-robot
          reset, and the reload adding or removing a move triggers. The robot
          kept what it had throughout, so it is said rather than raised. */}
      {policies?.change_error && (
        <p className="sub">The last change did not take: {policies.change_error}</p>
      )}
      <ul className="rows">
        {policies?.slots.map((s) => (
          <li key={s.slot}>
            <span className="row">
              <span className="row-main">
                {s.slot}
                {s.overridden && <span className="tag"> changed</span>}
              </span>
              <span className="row-sub">
                {/* An empty slot is a capability this robot does not have —
                    roller mode has no standing network — not a fault. */}
                {s.path === null
                  ? 'not part of this mode'
                  : `${s.origin ?? 'unknown'} · ${describe(s.path)}`}
                {s.error && ` · ${s.error}`}
              </span>
            </span>
            {s.overridden && (
              <button className="quiet" disabled={!!busy} onClick={() => void putBack(s.slot)}>
                put {s.slot} back
              </button>
            )}
          </li>
        ))}
      </ul>

      {policies?.slots.some((s) => s.overridden) && (
        <button disabled={!!busy} onClick={() => void putBack()}>
          Put everything back
        </button>
      )}

      <h2>the official set</h2>
      <button
        disabled={!!busy}
        onClick={() => void run('checking', policyCheck).then((r) => r && setOfficial(r))}
      >
        {busy === 'checking' ? 'looking…' : 'Check for a newer set'}
      </button>
      {official && (
        <p className="sub">
          {official.unreachable
            ? `Could not reach the Hub: ${official.unreachable}`
            : official.available && official.available !== official.installed
              ? `${official.available} is out; this robot has ${official.installed ?? 'none'}.`
              : `Up to date on ${official.installed ?? 'none'}.`}
        </p>
      )}
      {official && !official.unreachable && official.available !== official.installed && (
        <button disabled={!!busy} onClick={() => void installOfficial()}>
          {busy === 'installing' ? 'installing…' : `Install ${official.available}`}
        </button>
      )}
      {/* **A set on disk is not a set the robot is walking with.** `reloaded`
          is the daemon saying whether `robotd` picked it up, and false means
          one restart behind — true, and not a failure, so it is said rather
          than raised as an error. */}
      {installed && (
        <p className="sub">
          {installed.reloaded
            ? `Installed ${installed.installed}.`
            : `Installed ${installed.installed}, but the robot is still walking with ${installed.previous ?? 'the set it had'} — it picks the new one up when it restarts.`}
        </p>
      )}

      {said && <p className="sub">{said}</p>}
      {error && <p className="error">{error}</p>}
    </>
  );
}
