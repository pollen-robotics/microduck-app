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
  robotHealth,
  systemInfo,
  systemServices,
  type Health,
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setError(null);
    // Sequential rather than in parallel: they share one characteristic and one
    // write lock, so firing three at once only queues them behind each other
    // while making a failure harder to attribute.
    try {
      setInfo(await systemInfo());
      setHealth(await robotHealth());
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
    </>
  );
}
