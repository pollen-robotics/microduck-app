/**
 * Pick a robot.
 *
 * The first screen of a settings app is a list, and `app-path-design.md` §8.2
 * is the reason this one can be useful before anything connects: the name comes
 * from the SoC serial and the IPv4 rides in the advertisement, so a row can say
 * which robot it is and where it lives without costing a bond and a PIN.
 *
 * What it still cannot say is **which of three is the one in your hands**. That
 * needs a physical signal — §8.2's `identify` — and until it exists the honest
 * mitigation is copy rather than code: power one on at a time.
 */

import { useEffect, useState } from 'react';
import { scan, selectRobot, type Advertised } from '../robot/api';

type Props = { onPicked: (robot: Advertised) => void };

export default function Robots({ onPicked }: Props) {
  const [seen, setSeen] = useState<Advertised[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setScanning(true);
    setError(null);
    try {
      setSeen(await scan());
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
    }
  }

  // Scanning on arrival is right for a list whose whole job is to be current.
  useEffect(() => {
    void run();
  }, []);

  async function pick(robot: Advertised) {
    await selectRobot(robot.address);
    onPicked(robot);
  }

  const ours = seen?.filter((d) => d.serves_us || d.name.startsWith('duck-')) ?? [];
  const others = (seen?.length ?? 0) - ours.length;

  return (
    <>
      <h1>Your robots</h1>
      <p className="sub">Power one on at a time if you are not sure which is which.</p>

      <button onClick={run} disabled={scanning}>
        {scanning ? 'looking…' : 'Scan again'}
      </button>

      {error && <p className="error">{error}</p>}

      {seen && ours.length === 0 && !scanning && (
        <p className="sub">
          Nothing answering. A robot takes about a minute from power-on before its
          radio is up.
        </p>
      )}

      <ul className="rows">
        {ours.map((robot) => (
          <li key={robot.address}>
            <button className="row" onClick={() => void pick(robot)}>
              <span className="row-main">{robot.name || '(no name)'}</span>
              <span className="row-sub">
                {robot.ipv4 === null
                  ? 'older release'
                  : robot.ipv4 === '0.0.0.0'
                    ? 'no network'
                    : robot.ipv4}
                {robot.rssi !== null && ` · ${robot.rssi} dBm`}
                {robot.bonded && ' · paired'}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {others > 0 && (
        <p className="sub">
          {others} other Bluetooth {others === 1 ? 'device' : 'devices'} nearby, not
          robots.
        </p>
      )}
    </>
  );
}
