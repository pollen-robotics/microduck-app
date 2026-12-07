/**
 * My ducks: the robots this phone knows, and one tap to any that is here.
 *
 * **One sweep answers both questions this screen asks** — which known robots
 * are in range, and whether a robot nobody has set up is. `look_around` sorts
 * it in Rust, matching a sighting to a known robot by its Bluetooth address
 * or, when that has moved (§8.6), by its name.
 *
 * **Neither match is proof, and the tap is where the proof is taken.** Opening
 * a card points the session at the sighting's address *insisting on the
 * serial*, then asks the robot who it is. Only a robot that answers with the
 * remembered serial opens; anything else is refused on the card, by name. So
 * the one tap is also the one wait: connect, PIN and identity happen under a
 * "connecting…" on the card that was pressed, and the robot screen opens on a
 * robot that has already answered.
 *
 * No robot is opened without a tap, even when there is only one. Opening by
 * itself is fine for somebody with one duck and wrong for anybody with two.
 *
 * **Get help is here too**, because this is where somebody whose duck will
 * not connect is stuck: on a card that is not found or would not open, and at
 * the bottom for the rest (`Help.tsx` tries once, then says why).
 */

import { useEffect, useState } from 'react';
import PinForm from './PinForm';
import {
  accessError,
  forgetRobot,
  isPinError,
  PIN_NEEDED,
  knownRobots,
  lookAround,
  openKnown,
  systemInfo,
  type Advertised,
  type Nearby,
  type Remembered,
  type Sighting,
} from '../robot/api';
import ErrorNote from './ErrorNote';
import DuckMark from './DuckMark';
import { duckColour } from '../robot/colours';

type Props = {
  /** A known robot has answered with its serial; open it. */
  onOpened: (robot: Remembered) => void;
  /** Set up a new robot — the one tapped in the banner, if any. */
  onSetUp: (robot?: Advertised) => void;
  /** Get help about this duck, or about none in particular. */
  onHelp: (robot: Remembered | null) => void;
};

/** The last sweep, kept across visits so coming back to this screen shows
 *  where things were a moment ago instead of every card "looking…" for the
 *  four seconds a new sweep takes. Refreshed on every visit. */
let lastSweep: Nearby | null = null;

/** A stable key for a robot that may have no serial. */
const keyOf = (r: Remembered) => r.serial ?? r.address;

export default function Ducks({ onOpened, onSetUp, onHelp }: Props) {
  const [known, setKnown] = useState<Remembered[]>(lastSweep?.known.map((s) => s.robot) ?? []);
  const [nearby, setNearbyState] = useState<Nearby | null>(lastSweep);
  const setNearby = (next: Nearby | null | ((was: Nearby | null) => Nearby | null)) =>
    setNearbyState((was) => {
      const value = typeof next === 'function' ? next(was) : next;
      lastSweep = value;
      return value;
    });
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Which card is connecting, and what went wrong on which. */
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; why: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [forgetting, setForgetting] = useState<string | null>(null);
  /** The card asking for a PIN: a robot remembered without one, or whose
   *  remembered one was refused — somebody ran `set-pin` on it. */
  const [asking, setAsking] = useState<{ key: string; error: string | null } | null>(null);

  async function look() {
    setLooking(true);
    setError(null);
    try {
      setNearby(await lookAround());
    } catch (e) {
      // Bluetooth off, or permission refused: the radio's own sentence.
      setError(String(e));
    } finally {
      setLooking(false);
    }
  }

  useEffect(() => {
    void knownRobots().then(setKnown);
    void look();
  }, []);

  async function open(sighting: Sighting, pin?: string) {
    if (!sighting.seen || opening) return;
    const key = keyOf(sighting.robot);
    setOpening(key);
    setFailed(null);
    try {
      await openKnown(sighting.seen.address, sighting.robot.serial, pin);
      // Connects, sends the PIN, and refuses a robot whose serial is not this
      // one's. Its answer is also what keeps the stored name current.
      const info = await systemInfo();
      setAsking(null);
      onOpened({ ...sighting.robot, name: info.name, address: sighting.seen.address });
    } catch (e) {
      if (isPinError(e)) {
        // Asked for on the card itself. A typed PIN that worked is stored by
        // the same `system_info` that just failed.
        setAsking({
          key,
          error: String(e) === PIN_NEEDED ? null : accessError(e),
        });
      } else {
        setFailed({ key, why: String(e) });
      }
    } finally {
      setOpening(null);
    }
  }

  async function forget(robot: Remembered) {
    await forgetRobot(robot);
    setForgetting(null);
    const left = await knownRobots();
    setKnown(left);
    setNearby((was) =>
      was ? { ...was, known: was.known.filter((s) => keyOf(s.robot) !== keyOf(robot)) } : was,
    );
    if (left.length === 0) onSetUp();
  }

  /** Every known robot, with what the last sweep heard of it — or, for one
   *  that sweep predates (just set up), nothing yet, which reads as
   *  "looking". */
  const cards: { sighting: Sighting; swept: boolean }[] = known.map((robot) => {
    const sighting = nearby?.known.find((s) => keyOf(s.robot) === keyOf(robot));
    return sighting
      ? { sighting: { ...sighting, robot }, swept: true }
      : { sighting: { robot, seen: null }, swept: false };
  });
  const fresh = nearby?.new ?? [];

  return (
    <>
      <div className="title-row">
        <h1>My ducks</h1>
        <button className="link" onClick={() => setEditing(!editing)}>
          {editing ? 'Done' : 'Edit'}
        </button>
      </div>
      <p className="sub">{looking ? 'Looking around…' : 'Tap a duck to connect.'}</p>

      {error && <ErrorNote text={error} />}

      <ul className="duck-cards">
        {cards.map(({ sighting, swept }) => {
          const key = keyOf(sighting.robot);
          const here = sighting.seen !== null;
          const state = opening === key ? 'connecting' : here ? 'here' : swept ? 'away' : 'looking';
          return (
            <li key={key}>
              {forgetting === key ? (
                <div className="duck-card ask">
                  <p className="row-main">Forget {sighting.robot.name}?</p>
                  <p className="row-sub">
                    The duck itself is not changed. Set it up again to get it back.
                  </p>
                  <button className="danger" onClick={() => void forget(sighting.robot)}>
                    Forget it
                  </button>
                  <button className="quiet" onClick={() => setForgetting(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <div className={`duck-card ${state}`}>
                  <button
                    className="duck-card-main"
                    disabled={editing || !here || opening !== null}
                    onClick={() => void open(sighting)}
                  >
                    <DuckMark colour={duckColour(sighting.robot)} />
                    <span className="duck-card-text">
                      <span className="row-main">{sighting.robot.name || 'a duck'}</span>
                      <span className="row-sub">
                        <span className={`dot ${state}`} />
                        {state === 'connecting' && 'connecting…'}
                        {state === 'here' &&
                          (sighting.seen?.ipv4 ? 'nearby · on wifi' : 'nearby · no wifi')}
                        {state === 'away' && 'not found — off, or out of range'}
                        {state === 'looking' && 'looking…'}
                      </span>
                    </span>
                    {state === 'here' && !editing && <span className="chev">›</span>}
                  </button>
                  {editing && (
                    <button className="link danger-text" onClick={() => setForgetting(key)}>
                      Forget
                    </button>
                  )}
                  {failed?.key === key && <ErrorNote text={failed.why} />}
                  {(failed?.key === key || state === 'away') && !editing && (
                    <button className="link" onClick={() => onHelp(sighting.robot)}>
                      Get help
                    </button>
                  )}
                  {asking?.key === key && !editing && (
                    <PinForm
                      name={sighting.robot.name || 'this duck'}
                      error={asking.error}
                      busy={opening === key}
                      onSubmit={(pin) => void open(sighting, pin)}
                      onCancel={() => setAsking(null)}
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {fresh.length > 0 && !editing && (
        <div className="banner">
          <div className="banner-head">
            {/* Its own colour if this phone knew it before, forgotten since. */}
            {fresh.length === 1 && <DuckMark colour={duckColour(fresh[0])} />}
            <p className="row-main">
              {fresh.length === 1
                ? `A new duck is nearby: ${fresh[0].name}`
                : `${fresh.length} new ducks are nearby`}
            </p>
          </div>
          <button onClick={() => onSetUp(fresh.length === 1 ? fresh[0] : undefined)}>
            Set it up
          </button>
        </div>
      )}

      <div className="actions">
        <button className="quiet" onClick={() => void look()} disabled={looking}>
          {looking ? 'Looking…' : 'Look again'}
        </button>
        <button className="quiet" onClick={() => onSetUp()}>
          ＋ Set up a new duck
        </button>
        <button className="quiet" onClick={() => onHelp(known.length === 1 ? known[0] : null)}>
          Get help
        </button>
      </div>
    </>
  );
}
