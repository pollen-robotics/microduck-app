/**
 * Is the robot alright, and what is running on it.
 *
 * The landing screen after picking a robot, because it is the question someone
 * has before they have a task. Three calls: `system.info` for who it is,
 * `robot.health` for whether it is well, `system.services` for what is running.
 *
 * Two rules from the protocol that a screen is the one place to get wrong:
 *
 * **An absent battery is not a flat one.** `duck_ipc_proto::HealthResult` says
 * so explicitly — absent means not read yet, which is the first second after
 * startup, a bus that cannot answer, or an older `robotd`. Drawing it as empty
 * would invent a fault.
 *
 * **`degraded` changes what the user should do.** An unhealthy robot whose
 * fault is a property of the board — no servo power, say — is not a robot whose
 * release is bad, and telling someone to roll back would waste an update and
 * fix nothing.
 */

import { useEffect, useState } from 'react';
import {
  robotDo,
  robotEnable,
  robotHealth,
  robotInit,
  robotPolicies,
  setName,
  systemInfo,
  systemReboot,
  systemServices,
  type Health,
  type Policies,
  type ServiceUnit,
  type SystemInfo,
} from '../robot/api';

/** Uptime, in the largest unit that is still honest. */
function uptime(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} days`;
}

export default function HealthScreen() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [services, setServices] = useState<ServiceUnit[] | null>(null);
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmReboot, setConfirmReboot] = useState(false);
  /** What the robot said the last time the policy was toggled. Its words, not
   *  a state kept here — see `robotEnable`. */
  const [driving, setDriving] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setError(null);
    // Sequential rather than in parallel: they share one characteristic and one
    // write lock, so firing three at once only queues them behind each other
    // while making a failure harder to attribute.
    try {
      setInfo(await systemInfo());
      setHealth(await robotHealth());
      setPolicies(await robotPolicies());
      setServices(await systemServices());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function rename(to: string) {
    setBusy(true);
    setError(null);
    try {
      // The robot stores a trimmed version and says so, so the reply is what
      // gets shown — echoing the input would show a name it does not have.
      const stored = await setName(to.trim());
      setInfo((was) => (was ? { ...was, name: stored.name } : was));
      setRenaming(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function reboot() {
    setBusy(true);
    setError(null);
    setConfirmReboot(false);
    try {
      await systemReboot();
    } catch (e) {
      // The robot going away *is* the reply here, so a link error is the
      // expected outcome rather than a failure worth showing.
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Stand it up — **which is two different calls**.
   *
   * A duck on its feet comes up with `robot.init`. A duck in its seat is held
   * there by the `sit_toggle` latch, which the daemon drives itself, and
   * `init` argues with that rather than winning. `robot.policies` says which
   * case this is, so this chooses; a client that guessed would sit a standing
   * duck down every other press, which is what the protocol added `sitting`
   * to stop.
   */
  async function standUp() {
    setBusy(true);
    setError(null);
    try {
      if (policies?.sitting === true) {
        await robotDo('sit_toggle');
      } else {
        await robotInit();
      }
      setPolicies(await robotPolicies());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** Start the policy, or stop it.
   *
   * Nothing here decides which. `padd` keeps no belief about whether the
   * policy is driving because one drifts from the robot's the moment anything
   * else moves it, and a phone has no better claim to that belief than the pad
   * does — so this toggles and reports whichever state the robot says it
   * reached.
   */
  async function toggleDriving() {
    setBusy(true);
    setError(null);
    try {
      const answer = await robotEnable();
      setDriving(answer.reason ?? (answer.accepted ? 'toggled' : 'refused'));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2>this robot</h2>
      {info && (
        <p className="robot">
          <strong>{info.name}</strong>
          <br />
          up {uptime(info.uptime_seconds)}
          {info.serial && ` · serial ${info.serial}`}
        </p>
      )}

      {info && renaming === null && (
        <button className="quiet" onClick={() => setRenaming(info.name)}>
          Rename this robot
        </button>
      )}

      {renaming !== null && (
        <div className="ask">
          <p className="row-sub">
            Three robots in a list all have names like <code>duck-c51b</code>,
            and none of them says which one is in front of you. Calling yours
            something is the cheapest fix there is.
          </p>
          <input
            value={renaming}
            autoFocus
            maxLength={40}
            onChange={(e) => setRenaming(e.target.value)}
          />
          <button disabled={busy || renaming.trim().length === 0} onClick={() => void rename(renaming)}>
            {busy ? 'renaming…' : 'Rename'}
          </button>
          <button className="quiet" onClick={() => setRenaming(null)}>
            Cancel
          </button>
          <p className="row-sub">
            The name in a scan list follows within a few seconds — the robot
            re-reads it rather than being told.
          </p>
        </div>
      )}

      <h2>standing up</h2>
      {/* **Always offered, because nothing here can tell whether it is
          needed.** Over this transport there is no field that says "the robot
          is limp": `enabled` is `[policy] enabled` from config — whether
          policies are loaded at all, a bench setting — and `homed` goes false
          for a second whenever a policy reloads. Gating the button on either
          hides it exactly when somebody needs it, which is what the first
          version of this screen did.

          The gamepad's Start button is always there too, and this is the same
          thing. */}
      <button onClick={() => void standUp()} disabled={busy}>
        {busy ? 'standing…' : policies?.sitting === true ? 'Get it up out of its seat' : 'Stand it up'}
      </button>
      <p className="sub">
        It stands where it is, so give it room. The same thing the Start button
        on the gamepad does — and harmless if it is already up.
      </p>
      {policies?.homed === false && (
        <p className="sub">
          Getting to its home pose. Skills are refused for about a second while
          it does.
        </p>
      )}

      {/* **The second press.** Standing up is the first thing the gamepad's
          Start button does and this is the second; without it a robot stood up
          from here answers every skill with "the policy is not driving". */}
      {/* **Not a secondary control.** It looked like one — small, dim, under a
          full-width button — and read as a caption. Standing up and starting
          to drive are two steps of one thing, so they are two buttons of the
          same size, in the order they are done. */}
      <button onClick={() => void toggleDriving()} disabled={busy}>
        {busy ? 'asking…' : 'Start / stop driving'}
      </button>
      <p className="sub">
        {driving
          ? `The robot says: ${driving}`
          : 'One button for both, as on the pad: the robot owns whether it is driving and says which it ended on, because a belief kept here would go stale the moment anything else moved it.'}
      </p>
      {policies?.enabled === false && (
        <p className="sub">
          Policies are switched off in this robot's config, so nothing is
          driving it — that is a bench setting rather than a fault, and
          standing it up will not change it.
        </p>
      )}

      <h2>health</h2>
      {health && (
        <p className="robot">
          <strong className={health.healthy ? 'ok' : 'bad'}>
            {health.healthy ? 'well' : health.degraded ? 'degraded' : 'not well'}
          </strong>
          {health.reason && (
            <>
              <br />
              {health.reason}
            </>
          )}
          {/* Only when it has actually been read. Absent is not zero volts. */}
          {health.battery && (
            <>
              <br />
              {health.battery.volts.toFixed(1)} V · {Math.round(health.battery.percent)}%
            </>
          )}
          {health.motors && (
            <>
              <br />
              servos {health.motors.max_c.toFixed(0)} °C at its hottest ({health.motors.hottest})
            </>
          )}
        </p>
      )}

      {health && !health.healthy && health.degraded && (
        <p className="sub">
          This is a property of the board rather than of the release it is running,
          so going back to an earlier release would not change it.
        </p>
      )}

      <h2>daemons</h2>
      <ul className="rows">
        {services?.map((s) => (
          <li key={s.unit}>
            <span className="row">
              <span className="row-main">
                <span className={s.state === 'active' ? 'ok' : 'bad'}>●</span>{' '}
                {s.unit.replace(/\.service$/, '')}
              </span>
              <span className="row-sub">
                {s.state}
                {s.identity && ` · ${s.identity.version}`}
                {/* Nothing published means stopped, or a build too old to say —
                    `state` is what tells those apart, so both are shown. */}
                {!s.identity && s.state === 'active' && ' · version not published'}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <p className="sub">
        `btd` is not in this list: it is the daemon serving this connection, so
        answering at all is what proves it is running.
      </p>

      {error && <p className="error">{error}</p>}
      <button className="quiet" onClick={refresh} disabled={busy}>
        {busy ? 'reading…' : 'Refresh'}
      </button>

      <h2>restart</h2>
      {confirmReboot ? (
        <div className="ask">
          <p className="row-sub">
            The robot restarts and this app loses it for a minute or so, then
            picks it up again. Nothing is discarded — settings, wifi and the
            installed release all survive.
          </p>
          <button disabled={busy} onClick={() => void reboot()}>
            {busy ? 'restarting…' : 'Restart the robot'}
          </button>
          <button className="quiet" onClick={() => setConfirmReboot(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button className="quiet" onClick={() => setConfirmReboot(true)} disabled={busy}>
          Restart the robot
        </button>
      )}
    </>
  );
}
