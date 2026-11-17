/**
 * Driving: the robot's camera, a stick, and one button.
 *
 * The video and the stick are `Teleop`'s, over WebRTC to `mediad` — see that
 * screen for why every twist is a notification that is never awaited and why
 * the deadman is what makes it safe. What is new here is the button.
 *
 * **One button, labelled by what the robot is doing.** Driving needs the
 * robot standing and its policy running, which on the Play screen was two
 * buttons whose effect you had to guess at ("Start / stop driving" is a
 * toggle). `robot.state` already says which state it is in, five times a
 * second, so the button can say the next step instead:
 *
 * - **fallen or limp**, nothing driving → *Stand up*: `robot.enable` with
 *   `on: true`, the pad's second Start. Not `robot.init`: that ramps the joints
 *   home, but a duck lying on its side stays on its side and `fallen` — read
 *   from gravity — stays true, so the button offered `init` again forever and
 *   somebody had to stand the duck up by hand. The enable hands it to the
 *   standing policy, which gets it up; `robotd` never refuses it for being down.
 * - **held** — up, nothing driving → *Start walking* (`robot.enable`).
 * - **walking** — the policy is driving and the duck is on its feet → the
 *   stick is live, and the button is *Sit down*: the `sit_toggle` skill, the
 *   same thing the pad does when it goes away, so stopping ends seated and
 *   idle rather than standing stiff.
 * - **sitting** → *Stand up*, the same latch the other way.
 *
 * Sitting is not in `robot.state` — the policy reads the same seated or not —
 * so `robot.policies` is read for it every couple of seconds, over Bluetooth.
 *
 * The button's calls go over Bluetooth, like everything but the video and the
 * stick, so it works even while WebRTC is still connecting.
 *
 * **The play modes live here too** — laser chase, soccer, the duck on its own,
 * and sing and light on a robot whose `btd` does not route them. Each walks
 * the robot or needs the camera, and `btd` keeps those off the radio, so the
 * datachannel is the one transport that may switch them. A chip is lit by
 * `robot.state`, never by the tap: the duck can be switched by an NFC tag or
 * the pad while this screen is open, and a chip that believed its own tap
 * would argue with the duck. The light is the exception, since the state does
 * not report it, so its chip says only what the last answer said.
 *
 * Leaving the screen stops the stick and leaves the modes as they are: "on its
 * own" is something to switch on and walk away from.
 */

import { useEffect, useRef, useState } from 'react';
import {
  ensureLocalNetwork,
  MODE_ID_BASE,
  MODE_ORDER,
  modeIsOn,
  modeLine,
  moveLine,
  netStatus,
  robotDo,
  robotEnable,
  robotPolicies,
  startDriving,
  stopLine,
  subscribeLine,
  videoLine,
  type PlayMode,
  type RobotState,
  type VideoInfo,
} from '../robot/api';
import { gameOfState, switches, type Game } from '../robot/games';
import { Session, type Phase } from '../robot/webrtc';
import Joystick, { type Vector } from './Joystick';
import ErrorNote from './ErrorNote';

/** How often a held stick repeats its twist, ms. Well inside the deadman. */
const REPEAT_MS = 100;

/** Full deflection, in the robot's units — `padd`'s defaults, so the stick
 *  asks for what the gamepad asks for. */
const MAX_LINEAR = 0.3;
const MAX_LINEAR_BACKWARD = 0.3;
const MAX_ANGULAR = 1.5;

type Twist = { vx: number; vy: number; vyaw: number };
const STILL: Twist = { vx: 0, vy: 0, vyaw: 0 };

/** How often to ask whether it is sitting, ms. */
const SITTING_POLL_MS = 2000;

/** What the robot is doing, as far as the button is concerned. */
type Mode = 'unknown' | 'down' | 'up' | 'sitting' | 'walking';

function modeOf(state: RobotState | null, sitting: boolean | null): Mode {
  if (!state) return 'unknown';
  // Fallen only matters while nothing drives: once the standing policy has it,
  // it is on its way up and the duck is the policy's, not the button's.
  if (state.policy === 'held') return state.safety.fallen || state.safety.limp ? 'down' : 'up';
  return sitting ? 'sitting' : 'walking';
}

/** The chips, in words. */
const MODE_WORDS: Record<PlayMode, string> = {
  laser: 'Laser chase',
  soccer: 'Soccer by hand',
  soccer_auto: 'Soccer',
  autonomous: 'On its own',
  theremin: 'Sing',
  flashlight: 'Light',
};

/** The chips this screen offers: the games, then the light. Soccer by hand
 *  (the pad's) lights the Soccer chip, whose off switches either kind off. */
const OFFERED: PlayMode[] = ['laser', 'soccer_auto', 'autonomous', 'theremin', 'flashlight'];

export default function Drive({ onBack }: { onBack: () => void }) {
  const video = useRef<HTMLVideoElement | null>(null);
  const session = useRef<Session | null>(null);
  const twist = useRef<Twist>(STILL);

  const [phase, setPhase] = useState<Phase>('idle');
  const [address, setAddress] = useState<string | null>(null);
  const [state, setState] = useState<RobotState | null>(null);
  const [info, setInfo] = useState<VideoInfo | null>(null);
  /** `robot.policies().sitting`; null until read, or from a robot too old. */
  const [sitting, setSitting] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** What the light's last answer said, the one mode `robot.state` omits. */
  const [lit, setLit] = useState(false);
  /** The modes asked for and not yet answered. */
  const [asking, setAsking] = useState<PlayMode[]>([]);

  useEffect(() => {
    const pause = () => {
      twist.current = STILL;
      session.current?.close();
    };
    const visibility = () => { if (document.hidden) pause(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pause);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pause);
    };
  }, []);

  // Where to reach it, asked over the radio that always works.
  useEffect(() => {
    void netStatus()
      .then((s) =>
        s.ip4 ? setAddress(s.ip4) : setError('This duck is not on a network, so there is no video.'),
      )
      .catch((e) => setError(String(e)));
    return () => {
      void stopLine().then((line) => session.current?.send(line));
      session.current?.close();
      session.current = null;
    };
  }, []);

  useEffect(() => {
    if (address) void connect();
  }, [address]);

  // `connect` awaits a permission dialog, which can outlast the screen.
  //
  // **Set on mount, not only at creation.** StrictMode in development mounts,
  // unmounts and mounts again; a ref that only ever went false stayed false
  // after that first pass, so every connect stopped right here with no error —
  // the video "paused" and "Waiting for the robot…" forever, in dev builds only.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function readSitting() {
    try {
      setSitting((await robotPolicies()).sitting ?? null);
    } catch {
      // The next read will do; the button keeps its last label meanwhile.
    }
  }

  useEffect(() => {
    void readSitting();
    const timer = setInterval(() => void readSitting(), SITTING_POLL_MS);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (phase !== 'connected') return;
    void subscribeLine(5).then((line) => session.current?.send(line));
    void videoLine().then((line) => session.current?.send(line));
    const timer = setInterval(() => {
      const { vx, vy, vyaw } = twist.current;
      void moveLine(vx, vy, vyaw).then((line) => session.current?.send(line));
    }, REPEAT_MS);
    return () => clearInterval(timer);
  }, [phase]);

  async function connect() {
    if (!address) return;
    session.current?.close();
    // Before the session exists: the permission dialog hides the page, and hiding closes the
    // session (the visibility effect above). See `ensureLocalNetwork`.
    try {
      await ensureLocalNetwork();
    } catch (e) {
      setError(String(e));
      setPhase('failed');
      return;
    }
    if (!mounted.current) return;
    const s = new Session(address, {
      onPhase: (p, detail) => {
        if (p !== 'connected') twist.current = STILL;
        if (p === 'failed') setError(detail ?? 'Could not connect to the video. Try again.');
        else if (p === 'signalling' || p === 'connected') setError(null);
        setPhase(p);
      },
      onStream: (stream) => {
        if (video.current) video.current.srcObject = stream;
      },
      onLine: (value) => {
        const line = value as { method?: string; params?: unknown; result?: unknown };
        if (line?.method === 'robot.state' && line.params) {
          setState(line.params as RobotState);
        } else if (line?.method === 'media.video' && line.params) {
          setInfo(line.params as VideoInfo);
        } else if (line?.result && (line.result as VideoInfo).rotate !== undefined) {
          setInfo(line.result as VideoInfo);
        } else {
          answered(value);
        }
      },
    });
    session.current = s;
    s.connect();
  }

  /** A mode's answer, by the id `teleop.rs` gave its request. */
  function answered(value: unknown) {
    const line = value as {
      id?: number;
      result?: { accepted?: boolean; reason?: string | null };
      error?: { message?: string };
    };
    if (typeof line?.id !== 'number') return;
    const mode = MODE_ORDER[line.id - MODE_ID_BASE];
    if (!mode) return;
    setAsking((was) => was.filter((m) => m !== mode));
    if (line.error) {
      setSaid(line.error.message ?? `${MODE_WORDS[mode]} was refused.`);
    } else if (line.result?.accepted === false) {
      setSaid(line.result.reason ?? `${MODE_WORDS[mode]} was refused.`);
    } else if (mode === 'flashlight') {
      setLit((was) => !was);
    }
  }

  /** Switch a mode, by what the robot says it is now. */
  function toggle(mode: PlayMode, on: boolean) {
    setSaid(null);
    setAsking((was) => [...was.filter((m) => m !== mode), mode]);
    void modeLine(mode, on).then((line) => session.current?.send(line));
  }

  /** A chip: the light flips on its own; a game goes on alone — the one that
   *  was on goes off first (`games.ts`), like a mode tag. */
  function tap(mode: PlayMode, on: boolean) {
    if (!on || mode === 'flashlight') {
      toggle(mode, on);
      return;
    }
    for (const s of switches(gameOfState(state), mode as Game)) toggle(s.mode, s.on);
  }

  /** **One chip lit for the games**, the game it is playing (`games.ts`): the
   *  duck on its own turns the laser and the ball on by itself, and lighting
   *  each switch showed "Laser chase" on beside "On its own" as if somebody
   *  had started both. */
  function isOn(mode: PlayMode): boolean {
    return mode === 'flashlight' ? lit : gameOfState(state) === mode;
  }

  /** Every mode that is on, off. The light only if this screen lit it. */
  function stopAll() {
    for (const mode of MODE_ORDER) {
      if (mode === 'flashlight' ? lit : modeIsOn(state, mode)) toggle(mode, false);
    }
  }

  /** Up is forward, right turns right — `vyaw` negated, since positive yaw
   *  turns left in the protocol. No strafing: one stick, two axes. */
  function steer(v: Vector) {
    const forward = v.y >= 0 ? MAX_LINEAR : MAX_LINEAR_BACKWARD;
    twist.current = { vx: v.y * forward, vy: 0, vyaw: -v.x * MAX_ANGULAR };
  }

  const mode = modeOf(state, sitting);
  const live = phase === 'connected';

  async function act() {
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      if (mode === 'walking' || mode === 'sitting') {
        // Sitting down and getting up are one latch. Read it fresh rather
        // than trusting a label two seconds old: toggling it the wrong way
        // stands up a duck somebody just asked to sit.
        twist.current = STILL;
        const now = (await robotPolicies()).sitting === true;
        if (now === (mode === 'sitting')) {
          const reply = await robotDo('sit_toggle');
          if (!reply.accepted) setSaid(reply.reason ?? 'it would not move');
        }
      } else if (mode === 'up') {
        const reply = await robotEnable();
        if (!reply.accepted) setSaid(reply.reason ?? 'it would not start');
      } else {
        const reply = await startDriving();
        if (!reply.accepted) setSaid(reply.reason ?? 'it would not get up');
      }
      await readSitting();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const label =
    mode === 'walking'
      ? 'Sit down'
      : mode === 'sitting'
        ? 'Stand up'
        : mode === 'up'
          ? 'Start walking'
          : mode === 'down'
            ? 'Stand up'
            : 'Waiting for the robot…';

  // The picture the right way up, as the robot says it is mounted.
  const mount = info ? ((info.rotate % 360) + 360) % 360 : 0;
  const quarter = mount === 90 || mount === 270;
  const [w, h] = info ? (quarter ? [info.height, info.width] : [info.width, info.height]) : [16, 9];

  const chip = !live
    ? phase === 'failed'
      ? { tone: 'bad', text: 'no video' }
      : phase === 'idle' || phase === 'closed'
        ? { tone: 'quiet', text: 'video paused' }
      : { tone: 'quiet', text: 'connecting…' }
    : state?.safety.fallen
      ? { tone: 'bad', text: 'fallen over' }
      : mode === 'down'
        ? { tone: 'quiet', text: 'resting' }
        : mode === 'up'
          ? { tone: 'quiet', text: 'standing' }
          : mode === 'sitting'
            ? { tone: 'quiet', text: 'sitting' }
            : mode === 'walking'
              ? { tone: 'ok', text: 'ready to drive' }
              : { tone: 'quiet', text: 'live' };

  return (
    <div className="drive-screen">
      <div className="drive-top">
        <button className="quiet back" onClick={onBack}>
          ← home
        </button>
        <span className={`chip ${chip.tone}`}>
          <span className={`dot ${live ? 'live' : 'stale'}`} />
          {chip.text}
        </span>
      </div>

      <div
        className="viewport"
        style={{
          aspectRatio: `${w} / ${h}`,
          width: h > w ? `calc(min(64vh, 80vw) * ${w} / ${h})` : '100%',
        }}
      >
        <video
          ref={video}
          className={`stream${mount ? ` turn${mount}` : ''}`}
          autoPlay
          playsInline
          muted
          controls={false}
        />
        <Joystick onChange={steer} disabled={!live || mode !== 'walking'} />
      </div>

      <button
        className={`drive-action ${mode === 'walking' ? 'stop' : 'go'}`}
        onClick={() => void act()}
        disabled={busy || mode === 'unknown'}
      >
        {busy ? '…' : label}
      </button>

      <div className="mode-chips" role="group" aria-label="Play modes">
        {OFFERED.map((mode) => {
          const on = isOn(mode);
          return (
            <button
              key={mode}
              className={`mode-chip${on ? ' on' : ''}`}
              aria-pressed={on}
              disabled={!live || asking.includes(mode)}
              onClick={() => tap(mode, !on)}
            >
              {asking.includes(mode) ? '…' : MODE_WORDS[mode]}
            </button>
          );
        })}
        {MODE_ORDER.some((m) => (m === 'flashlight' ? lit : modeIsOn(state, m))) && (
          <button className="mode-chip stop" disabled={!live} onClick={stopAll}>
            Stop all
          </button>
        )}
      </div>
      {state?.laser && <p className="sub center">Laser: {state.laser.camera}</p>}
      {state?.soccer?.autonomous && <p className="sub center">Soccer: {state.soccer.phase}</p>}
      {said && <p className="sub center">{said}</p>}
      {error && <ErrorNote text={error} />}
      {(phase === 'failed' || phase === 'closed' || phase === 'idle') && (
        <button className="quiet" onClick={() => void connect()}>
          Try the video again
        </button>
      )}
      {mode === 'walking' && (
        <p className="sub center">
          It walks while you hold the stick and stops when you let go — or when the link drops.
        </p>
      )}
      {state?.move.limited_by && state.move.limited_by.length > 0 && (
        <p className="sub center">limited by {state.move.limited_by.join(', ')}</p>
      )}
    </div>
  );
}
