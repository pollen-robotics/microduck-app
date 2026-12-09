/**
 * Setting up a new duck, one question per screen.
 *
 * **Find it, check it is yours, put it on wifi, name it, optionally sign it
 * in.** Each step reads the robot before asking anything of it, so a robot
 * that is already on a network is told so rather than asked again — which is
 * also what makes running this on a half-set-up robot safe, and what makes
 * every step after the first skippable without a special case.
 *
 * **All of it is Bluetooth**, because a robot out of a box has no network to
 * be reached over: `app-path-design.md` §2.2, and the reason this app is a
 * radio app at all.
 *
 * The robot becomes a known one the moment it first says who it is, not at the
 * end. A setup abandoned halfway leaves a duck on the list that says "no wifi",
 * which is true, and setting it up again picks up where it left off.
 */

import { useEffect, useState } from 'react';
import Account from './Account';
import PinForm from './PinForm';
import PrivacyLink from './PrivacyLink';
import Scanner from './Scanner';
import {
  accessError,
  canScan,
  forgetRobot,
  isPinError,
  PIN_NEEDED,
  lookAround,
  netConnect,
  netScan,
  netStatus,
  robotChirp,
  selectRobot,
  setName,
  setupCodeRobot,
  systemInfo,
  type Advertised,
  type Joining,
  type NetStatus,
  type Network,
  type SystemInfo,
} from '../robot/api';
import { settle } from '../robot/settle';
import ErrorNote from './ErrorNote';
import { NAME_MAX, NAME_RULE, cleanName, isGoodName } from '../robot/naming';
import DuckMark, { HEADS } from './DuckMark';
import {
  COLOURS,
  COLOUR_WORDS,
  duckColour,
  setDuckColour,
  type DuckColour,
  type DuckKey,
} from '../robot/colours';

type Step = 'find' | 'hello' | 'wifi' | 'name' | 'colour' | 'account' | 'done';

/** The steps the dots count. `done` is where they lead, not one of them. */
const STEPS: Step[] = ['find', 'hello', 'wifi', 'name', 'colour', 'account'];

type Props = {
  /** The robot to set up, when the user already picked one on My ducks. */
  preselect?: Advertised;
  /** Leave without finishing. Absent when there is nowhere to go back to —
   *  a phone that knows no robot has only this screen. */
  onCancel?: () => void;
  /** Set up. The robot is connected and known. */
  onDone: (robot: { name: string; address: string; serial: string | null }) => void;
};

export default function Wizard({ preselect, onCancel, onDone }: Props) {
  const [step, setStep] = useState<Step>('find');
  /** Used once: coming back to the first step means choosing again. */
  const [pre, setPre] = useState(preselect);
  const [robot, setRobot] = useState<{ seen: Advertised; info: SystemInfo } | null>(null);

  const at = STEPS.indexOf(step);

  function back() {
    if (step === 'find' || step === 'hello') {
      setStep('find');
      setRobot(null);
      setPre(undefined);
      if (step === 'find') onCancel?.();
    } else {
      setStep(STEPS[at - 1]);
    }
  }

  return (
    <div className={step === 'find' ? 'wizard with-foot' : 'wizard'}>
      <div className="wizard-top">
        {(step !== 'find' || onCancel) && step !== 'done' ? (
          <button className="quiet back" onClick={back}>
            ← {step === 'find' ? 'my ducks' : 'back'}
          </button>
        ) : (
          <span />
        )}
        {step !== 'done' && (
          <ol className="dots" aria-label={`step ${at + 1} of ${STEPS.length}`}>
            {STEPS.map((s, i) => (
              <li key={s} className={i < at ? 'past' : i === at ? 'now' : ''} />
            ))}
          </ol>
        )}
      </div>

      {step === 'find' && (
        <Find
          preselect={pre}
          onFound={(seen, info) => {
            setRobot({ seen, info });
            setStep('hello');
          }}
        />
      )}
      {step === 'find' && (
        <div className="privacy-foot">
          <PrivacyLink />
        </div>
      )}
      {step === 'hello' && robot && (
        <Hello
          name={robot.info.name}
          onYes={() => setStep('wifi')}
          onNo={async () => {
            // It said who it was, so it was remembered. It is not this
            // person's, so it should not stay on their list.
            await forgetRobot({
              serial: robot.info.serial,
              address: robot.seen.address,
              name: robot.info.name,
              ipv4: null,
              last_used: 0,
            });
            setRobot(null);
            setPre(undefined);
            setStep('find');
          }}
        />
      )}
      {step === 'wifi' && <WifiStep onDone={() => setStep('name')} />}
      {step === 'name' && robot && (
        <NameStep
          current={robot.info.name}
          onDone={(name) => {
            setRobot({ ...robot, info: { ...robot.info, name } });
            setStep('colour');
          }}
        />
      )}
      {step === 'colour' && robot && (
        <ColourStep
          duck={{ serial: robot.info.serial, address: robot.seen.address }}
          name={robot.info.name}
          onDone={() => setStep('account')}
        />
      )}
      {step === 'account' && <SignIn onDone={() => setStep('done')} />}
      {step === 'done' && robot && (
        <>
          <div className="hero">
            <DuckMark big colour={duckColour({ serial: robot.info.serial, address: robot.seen.address })} />
            <h1>{robot.info.name} is ready</h1>
            <p className="sub">
              Next time, it is one tap from My ducks whenever it is switched on nearby.
            </p>
          </div>
          <button
            className="primary"
            onClick={() =>
              onDone({
                name: robot.info.name,
                address: robot.seen.address,
                serial: robot.info.serial,
              })
            }
          >
            Start playing
          </button>
        </>
      )}
    </div>
  );
}

// ── 1. find it ───────────────────────────────────────────────────────────────

/** How long to keep sweeping on its own before asking for a tap. A robot's
 *  radio is up 10–20 s after power-on; 20 sweeps (~80 s) covers somebody who
 *  switched it on and opened the app straight away. */
const AUTO_SWEEPS = 20;

function Find({
  preselect,
  onFound,
}: {
  preselect?: Advertised;
  onFound: (seen: Advertised, info: SystemInfo) => void;
}) {
  const [fresh, setFresh] = useState<Advertised[] | null>(null);
  const [sweeps, setSweeps] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  /** The robot whose PIN is being asked for: one tapped here, or the one
   *  chosen on My ducks. */
  const [asking, setAsking] = useState<Advertised | null>(preselect ?? null);
  const [pinError, setPinError] = useState<string | null>(null);
  /** Sweeping on its own. Off while a robot chosen on My ducks is being
   *  opened, and back on if that is cancelled or fails. */
  const [auto, setAuto] = useState(!preselect);
  /** A setup code read off a label. It names the robot — its first name, which
   *  it advertises until renamed — so that one is opened without asking, and a
   *  robot tapped in the list is opened with it instead of the form. */
  const [scanned, setScanned] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanAvailable, setScanAvailable] = useState(false);
  const target = scanned ? setupCodeRobot(scanned) : null;
  // By the name it advertises, or — renamed since its label was printed — by
  // the first name its extended advertisement carries.
  const match = target
    ? fresh?.find((seen) => seen.name === target || seen.first_name === target)
    : undefined;

  useEffect(() => {
    void canScan()
      .then(setScanAvailable)
      .catch(() => setScanAvailable(false));
  }, []);

  async function connect(seen: Advertised, pin: string) {
    setConnecting(seen.address);
    setError(null);
    setPinError(null);
    try {
      await selectRobot(seen.address, pin);
      // The connect, the PIN and the robot saying who it is — which is also
      // what makes it a known robot, PIN included.
      onFound(seen, await systemInfo());
    } catch (e) {
      setConnecting(null);
      if (isPinError(e)) {
        // Stay on the PIN: a typo is the likely story. The refusal says how
        // many tries the robot has left on this connection. A scanned code that
        // was refused lands here too, on the form, and is not tried again.
        setScanned(null);
        setAsking(seen);
        setPinError(String(e) === PIN_NEEDED ? null : accessError(e));
        return;
      }
      setError(String(e));
      setAsking(null);
      // Dropped, or the effect that opens the scanned robot would retry it at
      // once, and forever, against a robot that just failed. Scan again.
      setScanned(null);
      setAuto(true);
    }
  }

  // Keep looking while there is nothing to show, so switching the duck on is
  // the only thing anybody has to do.
  useEffect(() => {
    if (!auto) return;
    const found = fresh && fresh.length > 0 && (!target || match);
    if (connecting || asking || scanning || found || sweeps >= AUTO_SWEEPS) return;
    let gone = false;
    void lookAround()
      .then((nearby) => !gone && setFresh(nearby.new))
      .catch((e) => !gone && setError(String(e)))
      .finally(() => !gone && setSweeps((n) => n + 1));
    return () => {
      gone = true;
    };
  }, [sweeps, connecting, asking, auto, scanning]);

  // The robot the scanned code names has shown up: open it, no questions.
  useEffect(() => {
    if (scanned && match && !connecting && !asking) void connect(match, scanned);
  }, [scanned, match, connecting, asking]);

  const searching =
    auto &&
    !connecting &&
    !asking &&
    (!fresh || fresh.length === 0 || (target !== null && !match)) &&
    sweeps < AUTO_SWEEPS;

  if (asking) {
    return (
      <>
        <h1>Check it is yours</h1>
        <p className="sub">So only somebody with the duck in hand can set it up.</p>
        <div className="duck-card static">
          <DuckMark colour={duckColour(asking)} />
          <span className="duck-card-text">
            <span className="row-main">{asking.name}</span>
          </span>
        </div>
        <PinForm
          name={asking.name}
          error={pinError}
          busy={connecting !== null}
          onSubmit={(pin) => void connect(asking, pin)}
          onCancel={() => {
            setAsking(null);
            setPinError(null);
            setAuto(true);
          }}
        />
      </>
    );
  }

  return (
    <>
      <h1>Switch on your duck</h1>
      <p className="sub">
        Keep it close to this phone. It shows up here 10–20 seconds after it is
        switched on.
      </p>

      {scanAvailable && !scanned && (
        <button
          className="primary"
          onClick={() => setScanning(true)}
          disabled={connecting !== null}
        >
          Scan the QR code on its label
        </button>
      )}
      {target && (
        <p className="sub">
          Looking for <strong>{target}</strong>. If it has been renamed, pick it below.
        </p>
      )}
      {scanning && (
        <Scanner
          onCode={(code) => {
            setScanning(false);
            setScanned(code);
            setError(null);
            setSweeps(0);
            setAuto(true);
          }}
          onClose={() => setScanning(false)}
        />
      )}

      {searching && !error && <p className="pulse">Looking for ducks…</p>}
      {error && <ErrorNote text={error} />}

      {fresh && fresh.length > 0 && (
        <>
          <h2>{fresh.length === 1 ? 'Found one' : 'Which one is yours?'}</h2>
          <ul className="duck-cards">
            {fresh.map((seen) => (
              <li key={seen.address}>
                <div className={`duck-card ${connecting === seen.address ? 'connecting' : 'here'}`}>
                  <button
                    className="duck-card-main"
                    disabled={connecting !== null}
                    onClick={() => (scanned ? void connect(seen, scanned) : setAsking(seen))}
                  >
                    <DuckMark colour={duckColour(seen)} />
                    <span className="duck-card-text">
                      <span className="row-main">{seen.name}</span>
                      {seen.first_name && seen.first_name !== seen.name && (
                        <span className="row-sub">label: {seen.first_name}</span>
                      )}
                      <span className="row-sub">
                        {connecting === seen.address
                          ? 'connecting…'
                          : seen.ipv4
                            ? 'already on a network'
                            : 'ready to set up'}
                      </span>
                    </span>
                    <span className="chev">›</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {!searching && !connecting && (
        <button
          className="quiet"
          onClick={() => {
            setFresh(null);
            setError(null);
            setSweeps(0);
            setAuto(true);
          }}
        >
          {fresh && fresh.length > 0 ? 'Look again' : 'Keep looking'}
        </button>
      )}
      {fresh?.length === 0 && !searching && (
        <p className="sub">
          Still nothing. Check it is switched on, and that it is not already in My ducks.
        </p>
      )}
    </>
  );
}

// ── 2. is it yours? ──────────────────────────────────────────────────────────

function Hello({ name, onYes, onNo }: { name: string; onYes: () => void; onNo: () => void }) {
  const [quacked, setQuacked] = useState<'yes' | 'no' | null>(null);

  async function quack() {
    try {
      await robotChirp();
      setQuacked('yes');
    } catch {
      // A robot whose motor daemon is not up yet cannot make a sound. That is
      // not a reason to stop the setup — the name is the other way to tell.
      setQuacked('no');
    }
  }

  useEffect(() => {
    void quack();
  }, []);

  return (
    <>
      <div className="hero">
        <DuckMark big quacking={quacked === 'yes'} />
        <h1>Did it quack?</h1>
        <p className="sub">
          {quacked === 'no'
            ? `${name} could not quack just now. If it is the only duck switched on, it is yours.`
            : `${name} just quacked, so you can tell it from any other duck nearby.`}
        </p>
      </div>
      <button className="primary" onClick={onYes}>
        Yes, that is my duck
      </button>
      <button className="quiet" onClick={() => void quack()}>
        Quack again
      </button>
      <button className="quiet" onClick={onNo}>
        No, it is a different one
      </button>
    </>
  );
}

// ── 3. wifi ──────────────────────────────────────────────────────────────────

/** Where a step is shown. **`wizard`**: one of the set-up questions, with a
 *  way past it. **`settings`**: changing it later, from the robot's settings,
 *  where leaving is the back button and finishing says so. Same step either
 *  way, so a robot set up without wifi is put on it by the screen it would
 *  have seen on the first day. */
export type StepMode = 'wizard' | 'settings';

export function WifiStep({
  onDone,
  mode = 'wizard',
}: {
  onDone: () => void;
  mode?: StepMode;
}) {
  const [status, setStatus] = useState<NetStatus | null>(null);
  const [networks, setNetworks] = useState<Network[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [joining, setJoining] = useState<Network | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  /** How far the join in flight has got, as the robot reports it. */
  const [progress, setProgress] = useState<Joining | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function sweep() {
    setBusy('sweeping');
    setError(null);
    try {
      setNetworks((await netScan()).networks);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const now = await netStatus();
        setStatus(now);
        if (!now.ip4) {
          setChoosing(true);
          await sweep();
        }
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  async function join(network: Network, secret: string) {
    setBusy('joining');
    setError(null);
    setProgress(null);
    // **`net.connect` answers once, at the end — up to 55 s later.** While it
    // runs, `net.status` says which step the join is on, and the robot answers
    // it at once (the two are on different lanes in `btd`). So it is read
    // alongside, and the screen says what is happening instead of spinning:
    // above all "the router refused the password", seconds before the call
    // itself gives up with `bad_key`. A robot older than v57 reports no
    // `joining`, and keeps the plain "Joining…".
    let joined = false;
    const follow = (async () => {
      while (!joined) {
        try {
          const now = await netStatus();
          if (!joined) setProgress(now.joining ?? null);
        } catch {
          // A missed read is not the join failing; the call itself says that.
        }
        await new Promise((wake) => setTimeout(wake, 800));
      }
    })();
    try {
      await netConnect(network.ssid, secret).finally(() => {
        joined = true;
        setProgress(null);
      });
      // Joined is not the same as reachable: wait for the address, which is
      // what everything after this needs.
      await settle(
        netStatus,
        (now) => {
          setStatus(now);
          return !!now.ip4;
        },
        { tries: 15, gap: 1000 },
      );
      setJoining(null);
      setPassphrase('');
      setChoosing(false);
    } catch (e) {
      // `BadKey` is the most common failure there is here, and the robot says
      // so in words.
      setError(String(e));
    } finally {
      joined = true;
      await follow;
      setProgress(null);
      setBusy(null);
    }
  }

  const online = !!status?.ip4 && !choosing;

  return (
    <>
      <h1>Connect it to wifi</h1>
      <p className="sub">
        So it can get updates and new moves, and you can drive it with video.
      </p>

      {online && status && (
        <div className="duck-card here static">
          <span className="duck-card-text">
            <span className="row-main">{status.ssid}</span>
            <span className="row-sub">
              <span className="dot here" />
              connected
            </span>
          </span>
        </div>
      )}

      {choosing && !joining && (
        <>
          {busy === 'sweeping' && <p className="pulse">Looking for networks…</p>}
          <ul className="rows">
            {networks?.map((n) => {
              const unsupported = n.security === 'enterprise' || n.security === 'wep';
              return (
                <li key={n.ssid}>
                  <button
                    className="row"
                    disabled={!!busy || unsupported}
                    onClick={() =>
                      n.saved || n.security === 'open' ? void join(n, '') : setJoining(n)
                    }
                  >
                    <span className="row-main">{n.ssid}</span>
                    <span className="row-sub">
                      {bars(n.signal)}
                      {n.saved && ' · saved'}
                      {n.security === 'open' && ' · open'}
                      {unsupported && ' · not supported'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {networks && (
            <button className="quiet" onClick={() => void sweep()} disabled={!!busy}>
              Look again
            </button>
          )}
        </>
      )}

      {joining && (
        <div className="ask">
          <p className="row-main">Password for {joining.ssid}</p>
          <input
            type="password"
            value={passphrase}
            autoFocus
            autoComplete="off"
            onChange={(e) => setPassphrase(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void join(joining, passphrase)}
          />
          <button
            className="primary"
            disabled={!!busy || passphrase.length === 0}
            onClick={() => void join(joining, passphrase)}
          >
            {busy === 'joining' ? 'Joining…' : 'Join'}
          </button>
          {busy === 'joining' && <JoinProgress joining={progress} />}
          <button
            className="quiet"
            onClick={() => {
              setJoining(null);
              setPassphrase('');
              setError(null);
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {busy === 'joining' && !joining && <JoinProgress joining={progress} />}
      {error && <ErrorNote text={error} />}

      {online ? (
        <>
          <button className="primary" onClick={onDone}>
            {mode === 'wizard' ? 'Continue' : 'Done'}
          </button>
          <button
            className="quiet"
            onClick={() => {
              setChoosing(true);
              if (!networks) void sweep();
            }}
          >
            Use another network
          </button>
        </>
      ) : (
        !joining &&
        mode === 'wizard' && (
          <button className="quiet" onClick={onDone}>
            Skip for now
          </button>
        )
      )}
    </>
  );
}

/** What a join step means to somebody holding the phone. */
const STEP: Record<Joining['step'], (ssid: string) => string> = {
  scanning: (ssid) => `Looking for ${ssid}…`,
  associating: () => 'Reaching the router…',
  authenticating: () => 'Checking the password…',
  key_rejected: () => 'The router refused the password.',
  addressing: () => 'Joined — getting an address…',
};

/** The join in flight: the step in words, and how much of the robot's own
 *  time limit has gone. Plain "Joining…" when the robot does not say. */
function JoinProgress({ joining }: { joining: Joining | null }) {
  if (!joining) return <p className="pulse">Joining…</p>;
  const refused = joining.step === 'key_rejected';
  const share = joining.timeout_seconds > 0 ? joining.elapsed_seconds / joining.timeout_seconds : 0;
  return (
    <div className="join-progress">
      <p className={refused ? 'error' : 'pulse'}>{STEP[joining.step](joining.ssid)}</p>
      {!refused && (
        <span className="gauge" aria-hidden>
          <span style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} />
        </span>
      )}
    </div>
  );
}

/** Signal as something a person reads at a glance. */
function bars(signal: number): string {
  if (signal >= 70) return 'strong signal';
  if (signal >= 40) return 'good signal';
  return 'weak signal';
}

// ── 4. name ──────────────────────────────────────────────────────────────────

export function NameStep({
  current,
  onDone,
  mode = 'wizard',
}: {
  current: string;
  onDone: (name: string) => void;
  mode?: StepMode;
}) {
  const [naming, setNaming] = useState(current.startsWith('duck-') ? '' : current);
  const [dropped, setDropped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const wanted = naming.trim();
    if (!wanted || wanted === current) return onDone(current);
    if (!isGoodName(wanted)) return setDropped(true);
    setBusy(true);
    setError(null);
    try {
      // The robot stores a trimmed version and says so; that is the name.
      onDone((await setName(wanted)).name);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Give it a name</h1>
      <p className="sub">
        It is how you will find it in My ducks.
        {mode === 'wizard' && ' You can change it later, in its settings.'}
      </p>
      <input
        value={naming}
        maxLength={NAME_MAX}
        placeholder={current}
        autoFocus
        autoCapitalize="words"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => {
          const cleaned = cleanName(e.target.value);
          setNaming(cleaned.name);
          setDropped(cleaned.dropped);
        }}
        onKeyDown={(e) => e.key === 'Enter' && void save()}
      />
      <p className={dropped ? 'sub error' : 'sub'}>{NAME_RULE}</p>
      {error && <ErrorNote text={error} />}
      <button className="primary" disabled={busy} onClick={() => void save()}>
        {busy
          ? 'Saving…'
          : !naming.trim()
            ? `Keep "${current}"`
            : mode === 'wizard'
              ? 'Continue'
              : 'Save'}
      </button>
    </>
  );
}

// ── 5. colour ────────────────────────────────────────────────────────────────

/** Which shell it has, so the app draws the duck in its own colour. Kept on
 *  this phone only (`robot/colours.ts`): nothing is sent to the robot. */
export function ColourStep({
  duck,
  name,
  onDone,
  mode = 'wizard',
}: {
  duck: DuckKey;
  name: string;
  onDone: (colour: DuckColour) => void;
  mode?: StepMode;
}) {
  const [picked, setPicked] = useState<DuckColour | null>(() => duckColour(duck));

  return (
    <>
      <h1>What colour is it?</h1>
      <p className="sub">
        So {name || 'it'} looks like itself in the app.
        {mode === 'wizard' && ' You can change it later, in its settings.'}
      </p>
      <ul className="colour-picks" role="radiogroup" aria-label="Its colour">
        {COLOURS.map((colour) => (
          <li key={colour}>
            <button
              role="radio"
              aria-checked={picked === colour}
              className={picked === colour ? 'pick picked' : 'pick'}
              onClick={() => setPicked(colour)}
            >
              <img src={HEADS[colour]} alt="" draggable={false} />
              <span>{COLOUR_WORDS[colour]}</span>
            </button>
          </li>
        ))}
      </ul>
      <button
        className="primary"
        disabled={!picked}
        onClick={() => {
          if (!picked) return;
          setDuckColour(duck, picked);
          onDone(picked);
        }}
      >
        {mode === 'wizard' ? 'Continue' : 'Save'}
      </button>
    </>
  );
}

// ── 6. account ───────────────────────────────────────────────────────────────

function SignIn({ onDone }: { onDone: () => void }) {
  return (
    <>
      <h1>Sign it in</h1>
      <p className="sub">
        With a Hugging Face account, you can reach your duck from anywhere and share it.
        This is optional, and you can do it later from its settings.
      </p>
      <Account onDone={onDone} />
    </>
  );
}
