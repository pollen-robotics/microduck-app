/**
 * The tail of a daemon's journal.
 *
 * This is the call BLE exists for, in the case it exists for: a robot whose
 * wifi never came up, or whose `robotd` died on boot, cannot be reached by ssh
 * — and that robot is exactly the one whose journal somebody needs. Refusing it
 * over the radio would mean the logs are readable over every transport except
 * the one available when things are broken.
 *
 * The unit list comes from `system.services` rather than being written here.
 * `configd` picks from a fixed list and refuses anything else, so hardcoding
 * one in the app would be a second copy free to disagree with it — and asking
 * the robot what it runs is a better answer anyway.
 */

import { useEffect, useState } from 'react';
import {
  systemLogs,
  systemServices,
  type Logs,
  type ServiceUnit,
} from '../robot/api';

/** How much to ask for. Small on purpose: a journal tail is the largest reply
 *  this app makes, and every line crosses a radio. */
const LINES = 120;

export default function LogsScreen() {
  const [units, setUnits] = useState<ServiceUnit[] | null>(null);
  const [unit, setUnit] = useState<string | null>(null);
  const [boot, setBoot] = useState(0);
  const [logs, setLogs] = useState<Logs | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void systemServices()
      .then(setUnits)
      .catch((e) => setError(String(e)));
  }, []);

  async function read(which: string, whichBoot: number) {
    setBusy(true);
    setError(null);
    setUnit(which);
    setBoot(whichBoot);
    try {
      setLogs(await systemLogs(which, LINES, whichBoot));
    } catch (e) {
      // An unknown unit comes back naming the ones the robot will read, so the
      // message is worth showing rather than replacing.
      setError(String(e));
      setLogs(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2>logs</h2>
      <ul className="rows">
        {units?.map((s) => {
          const name = s.unit.replace(/\.service$/, '');
          return (
            <li key={s.unit}>
              <button
                className="row"
                aria-current={unit === name}
                disabled={busy}
                onClick={() => void read(name, 0)}
              >
                <span className="row-main">{name}</span>
                <span className="row-sub">
                  {s.state}
                  {s.state === 'failed' && ' · this is the one to read'}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {error && <p className="error">{error}</p>}

      {logs && (
        <>
          <h2>
            {logs.unit}
            {boot !== 0 && ` · ${boot === -1 ? 'previous boot' : `${-boot} boots ago`}`}
          </h2>
          {logs.truncated && (
            <p className="sub">
              Older lines were dropped to fit what the radio can carry. This is
              the end of the journal, which is usually the part worth having.
            </p>
          )}
          <pre className="journal">
            {logs.lines.length === 0 ? 'nothing logged' : logs.lines.join('\n')}
          </pre>
          <nav>
            <button disabled={busy} onClick={() => void read(logs.unit, boot - 1)}>
              ← earlier boot
            </button>
            <button
              disabled={busy || boot === 0}
              onClick={() => void read(logs.unit, Math.min(0, boot + 1))}
            >
              later boot →
            </button>
          </nav>
          <p className="sub">
            A line wrapped in <code>-- … --</code> is the robot's, not the
            journal's: it marks where a daemon restarted, which a tail spanning
            an update cannot otherwise show.
          </p>
        </>
      )}
    </>
  );
}
