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
 * the bottom for the rest (`Help.tsx` tries once, then says why). With no duck
 * yet it is there all the same: a first setup that fails ends up here.
 */

import { useEffect, useState, type CSSProperties } from 'react';
import PinForm from './PinForm';
import {
  accessError,
  forgetRobot,
  isPinError,
  PIN_NEEDED,
  knownRobots,
  letGo,
  lookAround,
  openKnown,
  systemInfo,
  type Advertised,
  type Nearby,
  type Remembered,
  type Sighting,
} from '../robot/api';
import ErrorNote from './ErrorNote';
import { duckColour } from '../robot/colours';
import ShellHead, { SHELLS } from './ShellHead';
import { duckPattern } from '../robot/looks';
import { syncLooks } from '../robot/syncLooks';
import walk from '../assets/setup/walk.webp';
import sit from '../assets/setup/sit.webp';
import './setup.css';
import { useBack } from '../robot/backButton';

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
  // True from the start: arriving here always looks, after letting go of the robot.
  const [looking, setLooking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Which card is connecting, and what went wrong on which. */
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ key: string; why: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [forgetting, setForgetting] = useState<string | null>(null);
  /** The card asking for a PIN: a robot remembered without one, or whose
   *  remembered one was refused — somebody ran `set-pin` on it. */
  const [asking, setAsking] = useState<{ key: string; error: string | null } | null>(null);
  // Android's back closes what is open — a question, an error, Edit — before
  // it closes the app.
  useBack(
    forgetting || asking || failed || editing
      ? () => {
          setForgetting(null);
          setAsking(null);
          setFailed(null);
          setEditing(false);
        }
      : null,
    2,
  );
  /** The hello animation is playing; off for a moment to replay it. */
  const [run, setRun] = useState(true);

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
    // Let go of the robot first: one still held advertises as busy, and a sweep
    // made while the link closes can hear only that broadcast.
    void letGo()
      .catch(() => {})
      .then(look);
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
      await syncLooks({ serial: info.serial, address: sighting.seen.address }, info);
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
  }

  /** Every known robot, with what the last sweep heard of it — or, for one
   *  that sweep predates (just set up), nothing yet, which reads as
   *  "looking". */
  const cards: { sighting: Sighting; swept: boolean }[] = known.map((robot) => {
    const sighting = nearby?.known.find((s) => keyOf(s.robot) === keyOf(robot));
    return sighting
      ? { sighting: { ...sighting, robot }, swept: true }
      : { sighting: { robot, seen: null, in_use: false }, swept: false };
  });
  const fresh = nearby?.new ?? [];

  const hasDuck = known.length > 0;
  const full = known.length >= MAX_DUCKS;
  /** A duck nobody has set up is nearby: the set-up button offers that one. */
  const offer = fresh.length === 1 ? fresh[0] : undefined;
  const failedOn = failed && cards.find((c) => keyOf(c.sighting.robot) === failed.key);
  const askingOn = asking && cards.find((c) => keyOf(c.sighting.robot) === asking.key);
  const forgettingOn = forgetting && cards.find((c) => keyOf(c.sighting.robot) === forgetting);

  const addLabel = offer ? (
    <>
      Set up
      <br />
      {offer.name}
    </>
  ) : fresh.length > 1 ? (
    <>
      Set up a new duck
      <br />({fresh.length} nearby)
    </>
  ) : (
    <>
      Set up a new
      <br />
      Microduck
    </>
  );

  return (
    <div className="md-screen">
      <div className="md-top">
        <span className="md-wordmark">MICRODUCK</span>
        <button className="md-text" onClick={replay} aria-label="Play the hello animation again">
          <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </button>
      </div>

      <Hello short={full} run={run} onReplay={replay} />

      {!hasDuck && (
        <div className="md-fade">
          <h1>Meet your duck.</h1>
          <p className="sub" style={{ marginTop: 10, fontSize: 15, lineHeight: 1.55 }}>
            Let's switch it on, find it and put it on your Wi‑Fi. Then it's all yours.
          </p>
        </div>
      )}

      <div className="md-welcome-foot">
        {error && <ErrorNote text={error} />}

        {hasDuck && (
          <ul className="md-grid">
            {cards.map(({ sighting, swept }) => {
              const key = keyOf(sighting.robot);
              const here = sighting.seen !== null;
              const state =
                // A sweep running says more than the last one's "not found".
                opening === key
                  ? 'connecting'
                  : here
                    ? 'here'
                    : !swept || looking
                      ? 'looking'
                      : sighting.in_use
                        ? 'in-use'
                        : 'away';
              const colour = duckColour(sighting.robot) ?? 'cream';
              const name = sighting.robot.name || 'a duck';
              return (
                <li key={key}>
                  <button
                    className={`md-tile ${state}`}
                    style={{ '--accent': SHELLS[colour].accent } as CSSProperties}
                    aria-label={
                      state === 'away'
                        ? `${name}: not found`
                        : state === 'in-use'
                          ? `${name}: in use by another phone or computer`
                          : `Open ${name}`
                    }
                    // A duck not found is not a way into the report page:
                    // that is Help's, below.
                    disabled={
                      editing ||
                      state === 'looking' ||
                      state === 'connecting' ||
                      state === 'away' ||
                      state === 'in-use' ||
                      opening !== null
                    }
                    onClick={() => here && void open(sighting)}
                  >
                    <span className="where">
                      {state === 'connecting' && 'connecting…'}
                      {state === 'here' && (sighting.seen?.ipv4 ? 'nearby · wifi' : 'nearby')}
                      {state === 'away' && 'not found'}
                      {state === 'in-use' && 'in use'}
                      {state === 'looking' && 'looking…'}
                    </span>
                    <span className="head">
                      <ShellHead colour={colour} pattern={duckPattern(sighting.robot)} />
                    </span>
                    <span className="name">{name}</span>
                  </button>
                  {editing && (
                    <button
                      className="forget"
                      aria-label={`Forget ${name}`}
                      onClick={() => setForgetting(key)}
                    >
                      ✕
                    </button>
                  )}
                </li>
              );
            })}
            {!full && !editing && (
              <li>
                <button className={`md-add${fresh.length ? ' fresh' : ''}`} onClick={() => onSetUp(offer)}>
                  <span className="plus" aria-hidden>
                    +
                  </span>
                  <span>{addLabel}</span>
                </button>
              </li>
            )}
          </ul>
        )}

        {forgettingOn && (
          <div className="md-ask">
            <p className="row-main">Forget {forgettingOn.sighting.robot.name}?</p>
            <p className="sub">The duck itself is not changed. Set it up again to get it back.</p>
            <button className="danger" onClick={() => void forget(forgettingOn.sighting.robot)}>
              Forget it
            </button>
            <button className="quiet" onClick={() => setForgetting(null)}>
              Cancel
            </button>
          </div>
        )}

        {askingOn && !editing && (
          <div className="md-ask">
            <PinForm
              name={askingOn.sighting.robot.name || 'this duck'}
              error={asking.error}
              busy={opening === asking.key}
              onSubmit={(pin) => void open(askingOn.sighting, pin)}
              onCancel={() => setAsking(null)}
            />
          </div>
        )}

        {failedOn && failed && !editing && (
          <div className="md-ask">
            <ErrorNote text={failed.why} />
            <button className="quiet" onClick={() => onHelp(failedOn.sighting.robot)}>
              Get help
            </button>
          </div>
        )}

        {hasDuck && full && !editing && (
          <button className="md-add md-addbar" onClick={() => onSetUp(offer)}>
            <span className="plus" aria-hidden>
              +{' '}
            </span>
            Set up a new Microduck
          </button>
        )}

        {hasDuck ? (
          <div className="md-welcome-links">
            <button className="md-text" onClick={() => void look()} disabled={looking || editing}>
              {looking ? 'Looking…' : 'Look again'}
            </button>
            <button className="md-text" onClick={() => setEditing(!editing)}>
              {editing ? 'Done' : 'Edit'}
            </button>
            <button
              className="md-text"
              disabled={editing}
              onClick={() => onHelp(known.length === 1 ? known[0] : null)}
            >
              Help
            </button>
          </div>
        ) : (
          <>
            <button className="md-go" onClick={() => onSetUp(offer)}>
              Set up a new Microduck
            </button>
            <button className="md-text wide" onClick={() => onHelp(null)}>
              Help
            </button>
          </>
        )}
      </div>
    </div>
  );

  function replay() {
    setRun(false);
    window.setTimeout(() => setRun(true), 40);
  }
}

/** A phone holds this many ducks on the welcome grid before the set-up button
 *  moves under it. */
const MAX_DUCKS = 4;

/** The duck walks in, looks left and right, sits down and says hello. Tap to
 *  see it again. */
function Hello({ short, run, onReplay }: { short: boolean; run: boolean; onReplay: () => void }) {
  return (
    <div className={`md-stage${short ? ' short' : ''}`} onClick={onReplay}>
      {/* Keyed on the replay, so the rays turn again with the duck. */}
      <span key={String(run)} className="md-stage-rays" aria-hidden />
      <span className="md-stage-dots" aria-hidden />
      {run && (
        <div
          className="md-scene"
          role="img"
          aria-label="Microduck walks in, looks left and right, sits down and says hello"
        >
          <span className="shadow" aria-hidden />
          <div className="walker">
            <div>
              <img src={walk} alt="" draggable={false} />
            </div>
          </div>
          <img className="sitter" src={sit} alt="" draggable={false} />
          <div className="hello">
            <span className="md-bubble">
              <span>HELL</span>
              {[0, 1, 2, 3].map((i) => (
                <span key={i} className="o" style={{ animationDelay: `${(5.6 + i * 0.12).toFixed(2)}s` }}>
                  O
                </span>
              ))}
              <span>!</span>
              <svg width="24" height="20" viewBox="0 0 24 20" style={{ left: 170, bottom: -19 }}>
                <path d="M0 0h24L18 20z" fill="#FAF8F2" />
              </svg>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
