/**
 * Setting up a new duck, one question per screen, as the design draws it:
 * **turn it on, flash its QR code, check it quacked, put it on wifi, make it
 * yours, sign it in, say whether the pack came with it — ready.**
 *
 * Each step reads the robot before asking anything of it, so a robot that is
 * already on a network is told so rather than asked again — which is also
 * what makes running this on a half-set-up robot safe, and what makes every
 * step after finding it skippable without a special case.
 *
 * **All of it is Bluetooth**, because a robot out of a box has no network to
 * be reached over: `app-path-design.md` §2.2, and the reason this app is a
 * radio app at all.
 *
 * The robot becomes a known one the moment it first says who it is, not at the
 * end. A setup abandoned halfway leaves a duck on the list that says "no wifi",
 * which is true, and setting it up again picks up where it left off.
 */

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Account from './Account';
import PrivacyLink from './PrivacyLink';
import Scanner, { decodeImage } from './Scanner';
import ErrorNote from './ErrorNote';
import ShellHead, { GEO, PATTERN_SWATCH, SHELLS } from './ShellHead';
import { JoinProgress, bars, useWifi } from './Steps';
import {
  canScan,
  forgetRobot,
  isPinError,
  lookAround,
  robotChirp,
  selectRobot,
  setName,
  setupCodeOf,
  setupCodeRobot,
  netStatus,
  osApply,
  osCheck,
  osStatus,
  osSwitch,
  systemInfo,
  type Advertised,
  type OsStatus,
  type SystemInfo,
} from '../robot/api';
import { versionOf } from './Software';
import { withDetail } from '../robot/say';
import { NAME_MAX, NAME_RULE, cleanName, isGoodName } from '../robot/naming';
import {
  COLOURS,
  COLOUR_WORDS,
  duckColour,
  setDuckColour,
  type DuckColour,
  type DuckKey,
} from '../robot/colours';
import {
  PATTERNS,
  PATTERN_WORDS,
  duckPattern,
  setDuckHasPack,
  setDuckPattern,
  type Pattern,
} from '../robot/looks';
import powerSide from '../assets/setup/power-side.webp';
import qrBack from '../assets/setup/qr-back.webp';
import qrBattery from '../assets/setup/qr-battery.webp';
import gamepad from '../assets/setup/gamepad.webp';
import './setup.css';
import { useBack } from '../robot/backButton';
import { MOCK_STEP, NEW_DUCK } from '../devmock';

type Step =
  | 'power'
  | 'pad'
  | 'find'
  | 'found'
  | 'wifi'
  | 'custom'
  | 'account'
  | 'kit'
  | 'update'
  | 'done';

/** The steps the dots count. `done` is where they lead, not one of them. */
const ORDER: Step[] = ['power', 'pad', 'find', 'found', 'wifi', 'custom', 'account', 'kit', 'update'];

type Props = {
  /** Leave without finishing: back to My ducks. */
  onCancel?: () => void;
  /** Set up. The robot is connected and known. */
  onDone: (robot: { name: string; address: string; serial: string | null }) => void;
};

type Found = { seen: Advertised; info: SystemInfo };

/** The head drawn on the hero: 220 wide, centred in the 268-high picture box
 *  every step shares, so titles sit at the same height on each. */
const HEAD_W = 220;
const BOX_H = 268;

export default function Wizard({ onCancel, onDone }: Props) {
  // Always from the start, a duck seen on My ducks too: turning it on is
  // where the quack is heard, and the scan after it is what finds it.
  const [step, setStep] = useState<Step>(() =>
    MOCK_STEP === 'pad' || MOCK_STEP === 'find' || MOCK_STEP === 'update' ? MOCK_STEP : 'power',
  );
  /** Where the wifi step leads: on, the first time; back to the update, when
   *  that is what sent somebody to it. */
  const [afterWifi, setAfterWifi] = useState<Step>('custom');
  // The mock opened past finding (`&step=update`): the duck it would have found,
  // so the steps around it, which need one, have it.
  const [robot, setRobot] = useState<Found | null>(() =>
    MOCK_STEP === 'update'
      ? { seen: NEW_DUCK, info: { name: NEW_DUCK.name, serial: 'mock-new', uptime_seconds: 30 } }
      : null,
  );
  /** What "make it yours" chose, for the last screen's picture. */
  const [looks, setLooks] = useState<{ colour: DuckColour; pattern: Pattern } | null>(null);

  const at = ORDER.indexOf(step);
  const key: DuckKey | null = robot ? { serial: robot.info.serial, address: robot.seen.address } : null;

  function back() {
    if (step === 'power') return onCancel?.();
    if (step === 'find' || step === 'found') {
      setRobot(null);
      setStep(step === 'find' ? 'pad' : 'find');
      return;
    }
    setStep(ORDER[at - 1]);
  }

  const canBack = step !== 'done' && (step !== 'power' || !!onCancel);
  // Android's back is the Back above; on the last screen it does nothing,
  // where My ducks would skip Start playing.
  useBack(canBack ? back : () => {}, 1);

  return (
    <div className="md-screen">
      <div className="md-top">
        {canBack ? (
          <button className="md-text back" onClick={back}>
            <svg aria-hidden width="14" height="10" viewBox="0 0 14 10" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M13 5H2M5 1 1 5l4 4" />
            </svg>
            {step === 'power' ? 'My ducks' : 'Back'}
          </button>
        ) : (
          <span />
        )}
        {at >= 0 && (
          <ol className="md-dots" aria-label={`Step ${at + 1} of ${ORDER.length}`}>
            {ORDER.map((s, i) => (
              <li key={s} className={(i <= at ? 'on' : '') + (i === at ? ' now' : '')} />
            ))}
          </ol>
        )}
      </div>

      {step === 'power' && <Power onYes={() => setStep('pad')} />}
      {step === 'pad' && <Pad onOff={() => setStep('find')} />}
      {step === 'find' && (
        <Find
          onFound={(seen, info) => {
            setRobot({ seen, info });
            setStep('found');
          }}
        />
      )}
      {step === 'found' && robot && key && (
        <Hello
          robot={robot}
          colour={duckColour(key) ?? duckColour(robot.seen) ?? 'cream'}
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
            setStep('find');
          }}
        />
      )}
      {step === 'wifi' && <Wifi onDone={() => setStep(afterWifi)} />}
      {step === 'custom' && robot && key && (
        <Customize
          duck={key}
          current={robot.info.name}
          onDone={(name, chosen) => {
            setRobot({ ...robot, info: { ...robot.info, name } });
            setLooks(chosen);
            setStep('account');
          }}
        />
      )}
      {step === 'account' && (
        <>
          <Words
            plain
            title="Sign it in"
            sub="With a 🤗 Hugging Face account, you can reach your duck from anywhere and share it. This is optional, and you can do it later from its settings."
          />
          <div className="md-account">
            <Account onDone={() => setStep('kit')} />
          </div>
        </>
      )}
      {step === 'kit' && key && (
        <Kit
          onAnswer={(has) => {
            setDuckHasPack(key, has);
            setStep('update');
          }}
        />
      )}
      {step === 'update' && (
        <Update
          onWifi={() => {
            setAfterWifi('update');
            setStep('wifi');
          }}
          onDone={() => setStep('done')}
        />
      )}
      {step === 'done' && robot && key && (
        <Ready
          name={robot.info.name}
          colour={looks?.colour ?? duckColour(key) ?? 'cream'}
          pattern={looks?.pattern ?? duckPattern(key)}
          onStart={() =>
            onDone({ name: robot.info.name, address: robot.seen.address, serial: robot.info.serial })
          }
        />
      )}
    </div>
  );
}

// ── shared bits ──────────────────────────────────────────────────────────────

function Words({
  title,
  sub,
  kicker,
  plain,
}: {
  title: string;
  sub?: ReactNode;
  kicker?: string;
  /** No picture above: a gap instead, and left-aligned. */
  plain?: boolean;
}) {
  return (
    <div className={`md-words ${plain ? 'plain' : 'center'}`}>
      {kicker && <div className="md-kicker">{kicker}</div>}
      <h1>{title}</h1>
      {sub && <p>{sub}</p>}
    </div>
  );
}

/** A head in the picture box, with the rays behind it. */
function HeroHead({
  colour,
  pattern,
  zoom,
  children,
}: {
  colour: DuckColour;
  pattern?: Pattern;
  zoom?: boolean;
  children?: ReactNode;
}) {
  const h = Math.round(HEAD_W * GEO[SHELLS[colour].geo].ratio);
  return (
    <div className="md-hero">
      <span className="md-rays" aria-hidden />
      <ShellHead
        colour={colour}
        pattern={pattern}
        width={HEAD_W}
        className={zoom ? 'zoom' : undefined}
        style={{ top: Math.round((BOX_H - h) / 2) + 6, marginLeft: -HEAD_W / 2 }}
      />
      {children}
    </div>
  );
}

function Bubble({ children, tail }: { children: ReactNode; tail: ReactNode }) {
  return (
    <span className="md-bubble">
      {children}
      {tail}
    </span>
  );
}

// ── 1. turn it on ────────────────────────────────────────────────────────────

/** The three green LEDs on the side of the head, lit once it is on. */
const LEDS = [
  { left: 125.9, top: 75.1, delay: 0.24 },
  { left: 127.6, top: 80.4, delay: 0.12 },
  { left: 129.4, top: 85.5, delay: 0 },
];

function Power({ onYes }: { onYes: () => void }) {
  return (
    <>
      <div className="md-hero md-power">
        <img
          className="side"
          src={powerSide}
          alt="Microduck seen from the side, with the yellow power button on its back"
          draggable={false}
        />
        {LEDS.map((l) => (
          <span
            key={l.top}
            className="md-led"
            aria-hidden
            style={{ left: l.left, top: l.top, animationDelay: `${l.delay}s` }}
          />
        ))}
        <span className="md-press" aria-hidden>
          <span className="btn" />
          <span className="ring" />
          <span className="ring pink" />
          <span className="tag">
            <svg width="7" height="12" viewBox="0 0 7 12" style={{ position: 'absolute', left: -7, top: 6 }}>
              <path d="M7 0v12L0 6z" fill="#FFD23F" />
            </svg>
            PRESS
          </span>
        </span>
        <span aria-hidden>
          <Bubble
            tail={
              <svg width="22" height="16" viewBox="0 0 22 16" style={{ left: 84, top: -15 }}>
                <path d="M2 16h20L18 0z" fill="#FAF8F2" />
              </svg>
            }
          >
            QUACK!
          </Bubble>
        </span>
      </div>
      <Words
        title="Turn on your duck"
        sub="Press the yellow button on its back, then wait for Microduck to quack."
      />
      <div className="md-grow" />
      <button className="md-go" onClick={onYes}>
        Yes, it quacked
      </button>
      <div className="privacy-foot">
        <PrivacyLink />
      </div>
    </>
  );
}

// ── 1b. its gamepad off ──────────────────────────────────────────────────────

/**
 * **The gamepad off before the phone looks for the duck**, if it is on. Held
 * HOME turns it off, as the quick-start flyer says (its step 4). The drawing
 * is the flyer's, with its small buttons moved to where the real gamepad has
 * them: HOME under +, on the right.
 *
 * The picture shows it: a finger on HOME, a bar filling while it is held,
 * then the gamepad going dark.
 */
function Pad({ onOff }: { onOff: () => void }) {
  return (
    <>
      <div className="md-hero md-pad">
        <img
          className="pad"
          src={gamepad}
          alt="The gamepad, with its HOME button under the plus button, left of the coloured buttons"
          draggable={false}
        />
        <span className="md-hold" aria-hidden>
          <span className="ring" />
          <span className="ring pink" />
          <span className="tag">
            <svg width="7" height="12" viewBox="0 0 7 12" style={{ position: 'absolute', left: -7, top: 6 }}>
              <path d="M7 0v12L0 6z" fill="#FFD23F" />
            </svg>
            HOLD HOME
            <span className="bar">
              <span />
            </span>
          </span>
        </span>
        <span className="md-off" aria-hidden>
          OFF
        </span>
      </div>
      <Words
        title="Turn off its gamepad"
        sub="If the gamepad is on, hold its HOME button until its lights go out. Already off, or no gamepad: go on."
      />
      <div className="md-grow" />
      <button className="md-go" onClick={onOff}>
        It's off
      </button>
    </>
  );
}

// ── 2. find it ───────────────────────────────────────────────────────────────

/** How long to keep sweeping on its own before asking for a tap. A robot's
 *  radio is up 10–20 s after power-on; 20 sweeps (~80 s) covers somebody who
 *  switched it on and opened the app straight away. */
const AUTO_SWEEPS = 20;

/**
 * **The QR code on its label is the only way in.** It names the robot — its
 * first name, which it advertises until renamed — and proves it is yours, so
 * the robot it names is opened as soon as it shows up, with nothing to type.
 * A phone with a camera scans it (or picks a photo of it, from the scanner);
 * a device without one is asked for the photo straight away.
 *
 * A robot renamed since its label was printed does not advertise the name on
 * it: after a scan with no match, the ducks nearby are listed, and the one
 * tapped is opened with the scanned code.
 */
function Find({ onFound }: { onFound: (seen: Advertised, info: SystemInfo) => void }) {
  const [fresh, setFresh] = useState<Advertised[] | null>(null);
  const [sweeps, setSweeps] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [scanned, setScanned] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanAvailable, setScanAvailable] = useState<boolean | null>(null);
  /** Where its label is: on its head, or (no label there) the sticker on its back. */
  const [onBack, setOnBack] = useState(false);
  const photo = useRef<HTMLInputElement | null>(null);
  const target = scanned ? setupCodeRobot(scanned) : null;
  const match = target ? fresh?.find((seen) => seen.name === target) : undefined;

  useEffect(() => {
    void canScan()
      .then(setScanAvailable)
      .catch(() => setScanAvailable(false));
  }, []);

  async function connect(seen: Advertised, code: string) {
    setConnecting(seen.address);
    setError(null);
    try {
      await selectRobot(seen.address, code);
      // The connect, the code and the robot saying who it is — which is also
      // what makes it a known robot, code included.
      onFound(seen, await systemInfo());
    } catch (e) {
      setConnecting(null);
      // Either way the code is dropped: the effect that opens the scanned
      // robot would otherwise retry it at once, and forever.
      setScanned(null);
      setError(
        isPinError(e)
          ? `${seen.name} did not accept that code. Scan the QR code on its own label.`
          : String(e),
      );
    }
  }

  function gotCode(code: string) {
    setScanning(false);
    setScanned(code);
    setError(null);
    setSweeps(0);
  }

  async function readPhoto(picked: File | undefined) {
    if (!picked) return;
    try {
      const content = await decodeImage(picked);
      const code = content ? setupCodeOf(content.trim()) : null;
      if (code) gotCode(code);
      else
        setError(
          content
            ? 'The QR code in that photo is not a duck’s. Choose a photo of the one on its label.'
            : 'No QR code found in that photo. Try one where the code is sharp and fills more of the picture.',
        );
    } catch (e) {
      setError(withDetail('Could not read that photo. Try another one.', e));
    }
  }

  // Keep looking, so switching the duck on and scanning it is all anybody
  // has to do, in either order.
  useEffect(() => {
    const found = fresh && fresh.length > 0 && (!target || match);
    if (connecting || scanning || found || sweeps >= AUTO_SWEEPS) return;
    let gone = false;
    void lookAround()
      .then((nearby) => !gone && setFresh(nearby.new))
      .catch((e) => !gone && setError(String(e)))
      .finally(() => !gone && setSweeps((n) => n + 1));
    return () => {
      gone = true;
    };
  }, [sweeps, connecting, scanning]);

  // The robot the scanned code names has shown up: open it, no questions.
  useEffect(() => {
    if (scanned && match && !connecting) void connect(match, scanned);
  }, [scanned, match, connecting]);

  const searching = !connecting && (!fresh || fresh.length === 0 || (target !== null && !match)) && sweeps < AUTO_SWEEPS;
  /** Scanned, but no duck nearby goes by the name on the label. */
  const renamed = target !== null && !match && !!fresh && fresh.length > 0 && !connecting;

  return (
    <>
      {onBack ? (
        <div className="md-hero md-find">
          <img
            className="battery"
            src={qrBattery}
            alt="Microduck from behind, its battery out, with the QR code label in the battery bay"
            draggable={false}
          />
          <span className="md-scanframe in-bay" aria-hidden>
            <i />
            <i />
            <i />
            <i />
            <b />
          </span>
        </div>
      ) : (
        <div className="md-hero md-find">
          <img
            className="back"
            src={qrBack}
            alt="Microduck crouched, seen from behind, with the QR code label on its head"
            draggable={false}
          />
          <span className="md-scanframe" aria-hidden>
            <i />
            <i />
            <i />
            <i />
            <b />
          </span>
        </div>
      )}
      <Words
        title={onBack ? 'Scan the QR code on its back' : 'Flash the QR code'}
        sub={
          onBack ? (
            target ? (
              <>
                Put the battery back and turn it on. Looking for <strong>{target}</strong>: keep it
                close to this phone.
              </>
            ) : (
              'Turn the duck off and take its battery out: the QR code is behind it. Scan it, then put the battery back and turn the duck on.'
            )
          ) : target ? (
            <>
              Looking for <strong>{target}</strong>. Keep it close to this phone.
            </>
          ) : (
            'Keep it close to this phone. It shows up here 10–20 seconds after it is turned on.'
          )
        }
      />

      {renamed ? (
        <>
          <p className="sub" style={{ margin: '18px 0 0' }}>
            No duck nearby is called {target}. If it has been renamed, pick it:
          </p>
          <ul className="md-list">
            {fresh.map((seen) => (
              <li key={seen.address}>
                <button
                  className="md-duckcard"
                  style={{ '--accent': accentOf(seen) } as CSSProperties}
                  onClick={() => scanned && void connect(seen, scanned)}
                >
                  <img src={SHELLS[duckColour(seen) ?? 'cream'].head} alt="" />
                  <span>
                    <span className="name">{seen.name}</span>
                    <span className="state">{seen.ipv4 ? 'already on a network' : 'ready to set up'}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <div className="md-note" role="note">
            <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#FF2FA8" strokeWidth="2.2">
              <path d="m6 7 12 10-6 5V2l6 5L6 17" />
            </svg>
            <span>
              <b>Turn on Bluetooth.</b> This phone finds your duck over Bluetooth, so keep it on
              until setup is done.
            </span>
          </div>
          <div className="md-note" role="note">
            <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#FF2FA8" strokeWidth="2.2">
              <circle cx="8" cy="15" r="4" />
              <path d="M11 12 20 3M16 7l3 3M18 5l2 2" />
            </svg>
            <span>
              <b>This QR code is your duck's personal key.</b> Once it is scanned, peel it off the
              robot and keep it to yourself. Never share it with anyone.
            </span>
          </div>
        </>
      )}

      {error && <ErrorNote text={error} />}
      {!searching && !connecting && !renamed && fresh?.length === 0 && (
        <p className="sub" style={{ margin: '14px 0 0' }}>
          Still nothing. Check it is turned on, and that it is not already in My ducks.
        </p>
      )}

      <div className="md-grow" />

      {connecting ? (
        <div className="md-looking">Connecting…</div>
      ) : (
        searching && !error && <div className="md-looking">Looking for ducks…</div>
      )}

      {!scanned && scanAvailable !== null && (
        <button
          className="md-go"
          disabled={connecting !== null}
          onClick={() => (scanAvailable ? setScanning(true) : photo.current?.click())}
        >
          <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
            <path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5" />
            <path d="M8 8h3v3H8zM13 13h3v3h-3z" fill="currentColor" />
          </svg>
          {scanAvailable ? 'Scan the QR code' : 'Scan from a photo'}
        </button>
      )}
      {!scanned && !connecting && (
        <button className="md-text wide" onClick={() => setOnBack((back) => !back)}>
          {onBack ? 'It has a QR code on its head' : 'No QR code on its head?'}
        </button>
      )}
      {scanned && !connecting && (
        <button className="md-text wide" onClick={() => setScanned(null)}>
          Scan another code
        </button>
      )}
      {/* Only once the sweeping stopped on its own without the duck. */}
      {sweeps >= AUTO_SWEEPS && !connecting && !match && (
        <button
          className="md-text wide"
          onClick={() => {
            setFresh(null);
            setError(null);
            setSweeps(0);
          }}
        >
          Keep looking
        </button>
      )}

      <input
        ref={photo}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const picked = e.target.files?.[0];
          // Cleared so choosing the same photo again still fires `change`.
          e.target.value = '';
          void readPhoto(picked);
        }}
      />
      {scanning && <Scanner onCode={gotCode} onClose={() => setScanning(false)} />}
    </>
  );
}

const accentOf = (duck: DuckKey) => SHELLS[duckColour(duck) ?? 'cream'].accent;

// ── 3. is it yours? ──────────────────────────────────────────────────────────

function Hello({
  robot,
  colour,
  onYes,
  onNo,
}: {
  robot: Found;
  colour: DuckColour;
  onYes: () => void;
  onNo: () => void;
}) {
  const [quacked, setQuacked] = useState<'yes' | 'no' | null>(null);
  /** Bumped on each quack, so the bubble pops again. */
  const [round, setRound] = useState(0);
  const name = robot.info.name;
  const right = GEO[SHELLS[colour].geo].side === 'right';

  async function quack() {
    setQuacked(null);
    try {
      await robotChirp();
      setQuacked('yes');
      setRound((n) => n + 1);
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
      <HeroHead colour={colour} zoom>
        {quacked === 'yes' && (
          <span key={round} className={`md-quack ${right ? 'right' : 'left'}${round > 1 ? ' again' : ''}`} aria-hidden>
            <Bubble
              tail={
                <svg
                  width="22"
                  height="16"
                  viewBox="0 0 22 16"
                  style={{ left: right ? 14 : 'calc(100% - 36px)', bottom: -15, transform: `scaleX(${right ? 1 : -1})` }}
                >
                  <path d="M0 0h20L4 16z" fill="#FAF8F2" />
                </svg>
              }
            >
              QUACK!
            </Bubble>
          </span>
        )}
      </HeroHead>
      <Words
        kicker="Found one"
        title="Did it quack?"
        sub={
          quacked === 'no'
            ? `${name} could not quack just now. If it is the only duck turned on, it is yours.`
            : `${name} just quacked, so you can tell it from any other duck nearby.`
        }
      />
      <div className="md-grow" />
      <button className="md-go" onClick={onYes}>
        Yes, it quacked
      </button>
      <div className="md-welcome-links">
        <button className="md-text strong" onClick={() => void quack()}>
          Quack again
        </button>
        <button className="md-text" onClick={onNo}>
          No, not mine
        </button>
      </div>
    </>
  );
}

// ── 4. wifi ──────────────────────────────────────────────────────────────────

function Wifi({ onDone }: { onDone: () => void }) {
  const w = useWifi();
  const [scanning, setScanning] = useState(false);

  return (
    <>
      <Words
        plain
        title="Connect it to wifi"
        sub="So it can get updates and new moves, and you can drive it with video."
      />

      {w.online && w.status && (
        <div className="md-panel">
          <div className="big">{w.status.ssid}</div>
          <div className="ok">connected</div>
        </div>
      )}

      {w.choosing && !w.joining && (
        <>
          <ul className="md-nets">
            {w.networks?.map((n) => {
              const unsupported = n.security === 'enterprise' || n.security === 'wep';
              return (
                <li key={n.ssid}>
                  <button
                    disabled={!!w.busy || unsupported}
                    onClick={() =>
                      n.saved || n.security === 'open' ? void w.join(n, '') : w.setJoining(n)
                    }
                  >
                    <span className="ssid">{n.ssid}</span>
                    <span className="meta">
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
          {w.busy === 'sweeping' && <div className="md-looking" style={{ marginTop: 16 }}>Looking for networks…</div>}
        </>
      )}

      {w.joining && (
        <div style={{ marginTop: 22 }}>
          <label className="md-label" htmlFor="wifi-pass">
            Password for {w.joining.ssid}
          </label>
          <input
            id="wifi-pass"
            className="md-input plain"
            type="password"
            value={w.passphrase}
            autoFocus
            autoComplete="off"
            onChange={(e) => w.setPassphrase(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && w.joining && void w.join(w.joining, w.passphrase)}
          />
        </div>
      )}

      {w.busy === 'joining' && <JoinProgress joining={w.progress} />}
      {w.error && <ErrorNote text={w.error} />}

      <div className="md-grow" />

      {w.joining ? (
        <>
          <button
            className="md-go"
            disabled={!!w.busy || w.passphrase.length === 0}
            onClick={() => w.joining && void w.join(w.joining, w.passphrase)}
          >
            {w.busy === 'joining' ? 'Joining…' : 'Join'}
          </button>
          <button
            className="md-text wide"
            onClick={() => {
              w.setJoining(null);
              w.setPassphrase('');
              w.setError(null);
            }}
          >
            Cancel
          </button>
        </>
      ) : w.online ? (
        <>
          <button className="md-go" onClick={onDone}>
            Continue
          </button>
          <button
            className="md-text wide"
            onClick={() => {
              w.setChoosing(true);
              if (!w.networks) void w.sweep();
            }}
          >
            Use another network
          </button>
        </>
      ) : (
        <>
          <button className="md-go" onClick={() => setScanning(true)} disabled={!!w.busy}>
            Scan a Wi-Fi QR code
          </button>
          {w.networks && (
            <button className="md-text wide" onClick={() => void w.sweep()} disabled={!!w.busy}>
              Look again
            </button>
          )}
          <button className="md-text wide" onClick={onDone}>
            Skip for now
          </button>
        </>
      )}
      {scanning && (
        <Scanner
          kind="wifi"
          onCode={(text) => {
            setScanning(false);
            w.joinFromQr(text);
          }}
          onClose={() => setScanning(false)}
        />
      )}
    </>
  );
}

// ── 5. make it yours ─────────────────────────────────────────────────────────

/** Name, colour and stickers: a setup step, and the page the profile's head
 *  opens (`App.tsx`, page `looks`). */
export function Customize({
  duck,
  current,
  done = 'Looks good',
  onDone,
}: {
  duck: DuckKey;
  current: string;
  /** What the button says. */
  done?: string;
  onDone: (name: string, looks: { colour: DuckColour; pattern: Pattern }) => void;
}) {
  // A first name (`duck-xxxx`) is not offered as a name: the field starts empty.
  const [naming, setNaming] = useState(current.startsWith('duck-') ? '' : current);
  const [dropped, setDropped] = useState(false);
  const [colour, setColour] = useState<DuckColour>(() => duckColour(duck) ?? 'cream');
  const [pattern, setPattern] = useState<Pattern>(() => duckPattern(duck));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const swatch = SHELLS[colour].swatch;

  async function save() {
    const wanted = naming.trim();
    if (wanted && wanted !== current && !isGoodName(wanted)) return setDropped(true);
    setBusy(true);
    setError(null);
    try {
      // The robot stores a trimmed version and says so; that is the name.
      const name = wanted && wanted !== current ? (await setName(wanted)).name : current;
      setDuckColour(duck, colour);
      setDuckPattern(duck, pattern);
      onDone(name, { colour, pattern });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <HeroHead colour={colour} pattern={pattern} />
      <Words title="Make it yours" />
      <div className="md-grow" />

      <label className="md-label" htmlFor="duck-name">
        Name
      </label>
      <input
        id="duck-name"
        className="md-input"
        value={naming}
        maxLength={NAME_MAX}
        placeholder={current}
        autoCapitalize="words"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          const cleaned = cleanName(e.target.value);
          setNaming(cleaned.name);
          setDropped(cleaned.dropped);
        }}
        onKeyDown={(e) => e.key === 'Enter' && void save()}
      />
      {dropped && <p className="sub error" style={{ marginTop: -8 }}>{NAME_RULE}</p>}

      <div className="md-label">Colour · {COLOUR_WORDS[colour]}</div>
      <div className="md-swatches" role="radiogroup" aria-label="Shell colour">
        {COLOURS.map((c) => (
          <button
            key={c}
            role="radio"
            aria-checked={c === colour}
            aria-label={COLOUR_WORDS[c]}
            style={{ background: SHELLS[c].swatch }}
            onClick={() => setColour(c)}
          />
        ))}
      </div>

      <div className="md-label">Pattern · {PATTERN_WORDS[pattern]}</div>
      <div className="md-swatches spread" role="radiogroup" aria-label="Shell pattern">
        {PATTERNS.map((p) => (
          <button
            key={p}
            role="radio"
            aria-checked={p === pattern}
            aria-label={PATTERN_WORDS[p]}
            style={{
              backgroundColor: swatch,
              backgroundImage: PATTERN_SWATCH[p] ? `url(${PATTERN_SWATCH[p]})` : 'none',
            }}
            onClick={() => setPattern(p)}
          >
            {p === 'none' && (
              <svg aria-hidden width="38" height="38" viewBox="0 0 42 42">
                <path d="M6 36 36 6" stroke="#08080C" strokeWidth="2.5" />
              </svg>
            )}
          </button>
        ))}
      </div>

      {error && <ErrorNote text={error} />}
      <button className="md-go" disabled={busy} onClick={() => void save()}>
        {busy ? 'Saving…' : done}
      </button>
    </>
  );
}

// ── 7. the accessory pack ────────────────────────────────────────────────────

/** The NFC action cards in the pack, in each action's colour. */
const NFC = [
  {
    label: 'SOCCER',
    bg: '#8B5CF6',
    fg: '#FAF8F2',
    icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5l4 3-1.5 4.5h-5L8 10.5zM12 3v4.5M16 10.5l4.5-1.5M14.5 15l2.5 4M9.5 15 7 19M8 10.5 3.5 9',
  },
  { label: 'AUTONOMOUS', bg: '#FF7A2F', fg: '#08080C', icon: 'M12 2v4M12 18v4M2 12h4M18 12h4M12 8l3 4-3 4-3-4z' },
  {
    label: 'ROLLER',
    bg: '#2FF0E6',
    fg: '#08080C',
    icon: 'M4 5h8l2 8h6v4H4zM8 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  },
  {
    label: 'LASER CHASE',
    bg: '#FFD23F',
    fg: '#08080C',
    icon: 'M3 21 14 10M14 10l2-2M19 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM20 9l2 1M15 2l1 2M21 2l-1.5 1.5',
  },
];

function Kit({ onAnswer }: { onAnswer: (has: boolean) => void }) {
  return (
    <>
      <Words
        plain
        title="Got the pack?"
        sub="It comes with rollers and NFC action cards. If you have it, your duck shows you the games that use them. You can change this later from its settings."
      />
      <div className="md-panel md-kit">
        <div className="md-kit-head">
          <span>ACCESSORY PACK</span>
          <span>IN THE BOX</span>
        </div>
        <div className="md-kit-row">
          <svg aria-hidden width="40" height="40" viewBox="0 0 44 44" fill="none" stroke="#2FF0E6" strokeWidth="2.6">
            <path d="M8 8h14l4 14h10v8H8z" />
            <circle cx="13" cy="36" r="4" />
            <circle cx="31" cy="36" r="4" />
          </svg>
          <span>
            <b>ROLLERS</b>
            <span>Clip them on its feet so it can roll around.</span>
          </span>
        </div>
        <div className="md-kit-row">
          <svg aria-hidden width="40" height="40" viewBox="0 0 44 44" fill="none" stroke="#FF7A2F" strokeWidth="2.6">
            <path d="M10 6h20v32H10z" />
            <path d="M15 18c3-3 7-3 10 0M17 22c2-2 4-2 6 0" />
            <circle cx="20" cy="27" r="1.4" fill="#FF7A2F" />
            <path d="M30 12h4v28H16" />
          </svg>
          <span>
            <b>NFC ACTION CARDS</b>
            <span>Tap a card on your duck to start an action.</span>
          </span>
        </div>
        <div className="md-kit-chips">
          {NFC.map((n) => (
            <span key={n.label} className="md-kit-chip" style={{ background: n.bg, color: n.fg }}>
              <svg aria-hidden width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d={n.icon} />
              </svg>
              <span>{n.label}</span>
            </span>
          ))}
        </div>
      </div>
      <div className="md-grow" />
      <button className="md-go" onClick={() => onAnswer(true)}>
        Yes, I have it
      </button>
      <button className="md-text wide" onClick={() => onAnswer(false)}>
        Not yet
      </button>
    </>
  );
}

// ── 8. update ────────────────────────────────────────────────────────────────

/** What the update step is showing. */
type UpdateView =
  | { at: 'looking' }
  | { at: 'offline' }
  | { at: 'failed'; why: string }
  | { at: 'ready'; status: OsStatus };

/** Reads while an update runs. */
const UPDATE_POLL_MS = 2000;
/** The phases of an update under way, as words. */
const UPDATE_PHASE: Record<string, (version: string) => string> = {
  downloading: (v) => `Downloading ${v}`,
  installing: (v) => `Installing ${v}`,
  rebooting: (v) => `Restarting into ${v}`,
};

/**
 * **Newest software before it plays.** A duck out of its box runs whatever
 * was flashed at the factory, which may be months behind what this app
 * expects (`robot.setMode`, `nfc.hold`…). So: ask the update server, and
 * offer the install here, while somebody is still in setup and waiting is
 * expected. Without wifi the duck cannot reach the server: say so, and offer
 * the wifi step, which comes back here. Skipping is always possible — Settings
 * → Software does the same later.
 */
function Update({ onWifi, onDone }: { onWifi: () => void; onDone: () => void }) {
  const [view, setView] = useState<UpdateView>({ at: 'looking' });
  /** An update started here: followed until the duck is back on the new build. */
  const [following, setFollowing] = useState(false);
  /** Seen at work since following began: a phase that is not idle, or the link
   *  gone, which is the reboot. Until then an idle read is before the work. */
  const sawWork = useRef(false);
  /** The build it ran when the update started, to tell "updated" from "same". */
  const from = useRef<string | null>(null);
  const [updated, setUpdated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function look() {
    setView({ at: 'looking' });
    try {
      const net = await netStatus();
      if (!net.ip4) {
        setView({ at: 'offline' });
        return;
      }
      let now = await osStatus();
      if (now.phase === 'idle') now = await osCheck();
      setView({ at: 'ready', status: now });
      if (['downloading', 'installing', 'rebooting'].includes(now.phase)) {
        sawWork.current = true;
        setFollowing(true);
      }
    } catch (e) {
      setView({ at: 'failed', why: String(e) });
    }
  }

  useEffect(() => {
    void look();
  }, []);

  useEffect(() => {
    if (!following) return;
    let stopped = false;
    let quiet = 0;
    const timer = setInterval(() => {
      void osStatus()
        .then((now) => {
          if (stopped) return;
          setView({ at: 'ready', status: now });
          if (now.phase !== 'idle') {
            sawWork.current = true;
            return;
          }
          quiet += 1;
          if (sawWork.current || quiet >= 10) {
            setFollowing(false);
            if (now.installed_build !== from.current)
              setUpdated(nameOf(now, now.installed_build) ?? 'To the newest version');
          }
        })
        .catch(() => {
          // The reboot, or the link coming back after it.
          sawWork.current = true;
        });
    }, UPDATE_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [following]);

  async function start(call: () => Promise<OsStatus>, was: OsStatus) {
    setBusy(true);
    try {
      from.current = was.installed_build;
      const now = await call();
      sawWork.current = now.phase !== 'idle';
      setView({ at: 'ready', status: now });
      setFollowing(true);
    } catch (e) {
      setView({ at: 'failed', why: String(e) });
    } finally {
      setBusy(false);
    }
  }

  const status = view.at === 'ready' ? view.status : null;
  const newer =
    status?.available && status.available.build !== status.installed_build
      ? status.available
      : null;
  /** Already installed in the other slot: a restart, no download. */
  const staged = !!newer && !!status?.other?.good && status.other.build === newer.build;
  const running =
    following || (!!status && ['downloading', 'installing', 'rebooting'].includes(status.phase));

  return (
    <>
      <Words
        plain
        title="Get the newest software"
        sub="New moves and fixes come as updates. It is best to start with the newest."
      />

      {view.at === 'looking' && (
        <div className="md-looking" style={{ marginTop: 22 }}>
          Looking for an update…
        </div>
      )}

      {view.at === 'offline' && (
        <div className="md-panel quiet">
          <div className="big">It needs wifi to update</div>
          <div className="md-update-sub">
            Your duck downloads updates itself, over its wifi. Connect it, and come back here.
          </div>
        </div>
      )}

      {view.at === 'failed' && <ErrorNote text={view.why} />}

      {status && running && (
        <div className="md-panel">
          <div className="big">
            {(UPDATE_PHASE[status.phase] ?? ((v: string) => `Updating ${v}`))(
              newer?.version ?? 'it',
            )}
            …
          </div>
          {status.phase === 'downloading' && (
            <span className="gauge md-update-gauge" aria-hidden>
              <span style={{ width: `${status.progress}%` }} />
            </span>
          )}
          <div className="md-update-sub">
            It restarts at the end, and is back in a minute or two. If the new version does not
            start, it goes back to this one by itself.
          </div>
        </div>
      )}

      {status && !running && updated && (
        <div className="md-panel">
          <div className="big">Updated</div>
          <div className="ok">{updated}</div>
        </div>
      )}

      {status && !running && !updated && (staged || newer) && (
        <div className="md-panel">
          <div className="big">Update available: {newer!.version}</div>
          <div className="md-update-sub">
            {staged
              ? 'Already downloaded: a restart starts it.'
              : `${megabytes(newer!.size)} to download, then it restarts into it.`}
          </div>
        </div>
      )}

      {status && !running && !updated && !newer && (
        <div className="md-panel">
          <div className="big">It is up to date</div>
          {nameOf(status, status.installed_build) && (
            <div className="ok">{nameOf(status, status.installed_build)}</div>
          )}
        </div>
      )}

      <div className="md-grow" />

      {view.at === 'offline' ? (
        <>
          <button className="md-go" onClick={onWifi}>
            Connect it to wifi
          </button>
          <button className="md-text wide" onClick={onDone}>
            Skip for now
          </button>
        </>
      ) : view.at === 'failed' ? (
        <>
          <button className="md-go" onClick={() => void look()}>
            Try again
          </button>
          <button className="md-text wide" onClick={onDone}>
            Skip for now
          </button>
        </>
      ) : status && running ? (
        <button className="md-text wide" onClick={onDone}>
          Continue, it finishes by itself
        </button>
      ) : status && !updated && newer ? (
        <>
          <button
            className="md-go"
            disabled={busy}
            onClick={() => void start(staged ? osSwitch : () => osApply(), status)}
          >
            {busy ? 'Starting…' : staged ? 'Restart into it' : 'Update now'}
          </button>
          <button className="md-text wide" onClick={onDone}>
            Later
          </button>
        </>
      ) : (
        <button className="md-go" onClick={onDone} disabled={view.at === 'looking'}>
          Continue
        </button>
      )}
    </>
  );
}

/** A build's version as people read it (`1.5.0`), or null when only its id
 *  is known: a 14-digit stamp says nothing to somebody setting up a duck. */
function nameOf(status: OsStatus, build: string | null): string | null {
  if (!build) return null;
  if (status.available?.build === build) return status.available.version;
  const named = versionOf(status, build);
  return named === build ? null : named;
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6)} MB`;
}

// ── 9. ready ─────────────────────────────────────────────────────────────────

function Ready({
  name,
  colour,
  pattern,
  onStart,
}: {
  name: string;
  colour: DuckColour;
  pattern: Pattern;
  onStart: () => void;
}) {
  return (
    <>
      <HeroHead colour={colour} pattern={pattern}>
        <span className="md-star" aria-hidden style={{ left: 26, top: 40, color: '#FF2FA8', rotate: '-12deg' }}>
          ★
        </span>
        <span
          className="md-star"
          aria-hidden
          style={{ right: 30, top: 70, fontSize: 32, color: '#2FF0E6', rotate: '14deg', animationDelay: '.12s' }}
        >
          ★
        </span>
        <span
          className="md-star"
          aria-hidden
          style={{ right: 54, bottom: 54, fontSize: 28, color: '#FFD23F', rotate: '-6deg', animationDelay: '.24s' }}
        >
          ★
        </span>
      </HeroHead>
      <Words
        title={`${name} is ready`}
        sub="Next time, it is one tap from My ducks whenever it is turned on nearby."
      />
      <div className="md-grow" />
      <button className="md-go" onClick={onStart}>
        Start playing
      </button>
    </>
  );
}
