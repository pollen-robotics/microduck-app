/**
 * What is running on the robot, and the way to make it all start again.
 *
 * **Kept together and kept behind a door**, because these two are the same
 * kind of thing: a list only somebody diagnosing a robot reads, and the blunt
 * instrument they reach for when the list looks wrong. Neither belongs on a
 * screen somebody is using the duck from — which is where both used to be.
 */

import { useEffect, useState } from 'react';
import { systemReboot, systemServices, type ServiceUnit } from '../robot/api';

export default function Daemons() {
  const [services, setServices] = useState<ServiceUnit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReboot, setConfirmReboot] = useState(false);

  async function refresh() {
    setBusy(true);
    setError(null);
    try {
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

  return (
    <>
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
