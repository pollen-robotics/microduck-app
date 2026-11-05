/**
 * Is the robot alright — and nothing else.
 *
 * **Facts, with no knobs on them.** What was here before mixed the question
 * "is it well" with the two buttons that get the robot going and with a
 * restart that takes it away, which made the screen answer to three different
 * people at once. The buttons belong where the robot is used, the restart
 * belongs with the rest of the machinery, and what is left is a page somebody
 * reads.
 *
 * Four calls, one per row: `system.info` for who it is, `robot.health` for
 * whether it is well, `net.status` for where it is, `account.status` for
 * whether it can be reached from outside. Each of those has its own screen for
 * *changing* it, under "set up"; this is the one place they are all visible at
 * once, which is what somebody wondering whether the duck is fine actually
 * wants.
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
  accountStatus,
  netStatus,
  onLinkState,
  robotHealth,
  systemInfo,
  throttled,
  type AccountStatus,
  type Health,
  type NetStatus,
  type SystemInfo,
} from '../robot/api';

/** Uptime, in the largest unit that is still honest. */
function uptime(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} days`;
}

export default function Robot() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [net, setNet] = useState<NetStatus | null>(null);
  const [account, setAccount] = useState<AccountStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setBusy(true);
    setError(null);
    // Sequential rather than in parallel: they share one characteristic and one
    // write lock, so firing four at once only queues them behind each other
    // while making a failure harder to attribute.
    try {
      setInfo(await systemInfo());
      setHealth(await robotHealth());
      setNet(await netStatus());
      setAccount(await accountStatus());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  /** **Read again when the link comes back**, because everything above it is
   *  then describing a robot from before it went away.
   *
   * This is the screen where that matters most and the only one where it is
   * safe to do bluntly: these four reads are cheap and change nothing. The
   * others deliberately survive a reconnect instead — the software screen is
   * following an update through the reboot that drops the link, and the drive
   * screen holds a WebRTC session that a re-read would have no reason to
   * disturb.
   */
  useEffect(() => {
    const stop = onLinkState((state) => {
      if (state === 'up') void refresh();
    });
    return () => {
      void stop.then((un) => un());
    };
  }, []);

  return (
    <>
      <h2>is it well</h2>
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
          {/* **Two temperatures, because they fail differently.** A duck that
              has been walking has hot servos and a cool board; a board in a
              warm enclosure with a blocked vent has it the other way round,
              and that one throttles the SoC to 408 MHz — which is the robot
              walking badly rather than the robot getting hot. Showing only the
              servos made one number stand for both. */}
          {typeof health.cpu_temp_c === 'number' && (
            <>
              <br />
              board {health.cpu_temp_c.toFixed(0)} °C
            </>
          )}
          {/* **What the heat is costing**, which the temperature on its own
              does not say: a board at 95 °C has already been cut to a fraction
              of its clock, and a duck walking badly at that point is short of
              CPU rather than short of policy.

              Both numbers, because either alone is half an answer. The level
              is the thermal governor's own action, so it says heat is the
              cause — but it is an index into a frequency table and says
              nothing about what was lost. The megahertz say what was lost, but
              a low ceiling can be somebody's userspace policy instead of heat.
              Shown together, and only when something is actually holding the
              clock down: an unthrottled board has nothing to report. */}
          {health.cpu_throttle && throttled(health.cpu_throttle) && (
            <>
              <br />
              <span className="bad">
                clocked down to {Math.round(health.cpu_throttle.khz / 1000)} MHz
                {health.cpu_throttle.max_khz > 0 &&
                  ` of ${Math.round(health.cpu_throttle.max_khz / 1000)}`}
              </span>
              {health.cpu_throttle.max_level > 0 &&
                ` · governor at ${health.cpu_throttle.level} of ${health.cpu_throttle.max_level}`}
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

      <h2>this robot</h2>
      {info && (
        <p className="robot">
          <strong>{info.name}</strong>
          <br />
          up {uptime(info.uptime_seconds)}
          {info.serial && ` · serial ${info.serial}`}
        </p>
      )}

      <h2>where it is</h2>
      <p className="robot">
        {net?.ssid ? (
          <>
            <strong>{net.ssid}</strong>
            {net.signal !== null && ` · ${net.signal}%`}
            <br />
            {net.ip4 ?? 'no address'}
          </>
        ) : (
          <span className="sub">
            Not on a wifi network, so video and driving have nothing to connect
            to. "Set up" joins one.
          </span>
        )}
      </p>

      <h2>who it belongs to</h2>
      <p className="robot">
        {account?.account ? (
          <>
            <strong>{account.account.username}</strong>
            {typeof account.account.expires_in === 'number' &&
              account.account.expires_in < 0 && (
                <>
                  <br />
                  Its sign-in has expired — it has not been online in a while.
                </>
              )}
          </>
        ) : (
          <span className="sub">
            Nobody, so it can only be reached from its own network.
          </span>
        )}
      </p>

      {error && <p className="error">{error}</p>}
      <button className="quiet" onClick={refresh} disabled={busy}>
        {busy ? 'reading…' : 'Refresh'}
      </button>
    </>
  );
}
