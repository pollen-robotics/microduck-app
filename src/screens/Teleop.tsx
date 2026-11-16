/**
 * Video, and driving.
 *
 * The one screen that is not BLE. `mobile-app.md` §1.2: the console needs an
 * address, which means it needs a network, which means it needs whatever the
 * radio is for — and this is the other half, where video and driving belong
 * because a 20-byte notification budget is not a control transport.
 *
 * **The address comes from the robot over Bluetooth.** `net.status` is already
 * a call this app makes, and its `ip4` is where to signal. That is the two
 * transports working as one thing rather than two: the radio that always works
 * tells you how to reach the one that is fast.
 *
 * **Every twist is sent as a notification and never awaited**, and the deadman
 * is what makes that safe: `robotd` zeroes the twist when intents stop
 * arriving, so a finger lifting off, a dropped link and a closed app all stop
 * the robot by the same mechanism. Nothing here has to get an "off" message
 * through for the robot to stop.
 */

import { useEffect, useRef, useState } from 'react';
import {
  ensureLocalNetwork,
  moveLine,
  netStatus,
  stopLine,
  subscribeLine,
  videoLine,
  type RobotState,
  type VideoInfo,
} from '../robot/api';
import { Session, type Phase } from '../robot/webrtc';
import Joystick, { type Vector } from './Joystick';

/** How often a held control repeats its twist, in ms. Ten a second is well
 *  inside the deadman's patience and nowhere near a rate worth worrying about
 *  on a datachannel. */
const REPEAT_MS = 100;

/** Full deflection, in the robot's units — **the same numbers the gamepad
 *  uses**.
 *
 *  Taken from `padd`'s `--max-linear`, `--max-linear-backward` and
 *  `--max-angular` rather than guessed at, which is how they were the first
 *  time: 0.15 and 0.6 were half and a fifth of these, and the robot duly
 *  barely moved. A stick on a phone and a stick on a pad are asking the same
 *  robot for the same thing, so they should ask for the same amount.
 *
 *  Reverse has a cap of its own because the prototype does, even though the
 *  two default to the same value — the asymmetry is a property of the robot
 *  and worth being able to express here rather than discovering it cannot be.
 */
const MAX_LINEAR = 0.3;
const MAX_LINEAR_BACKWARD = 0.3;
const MAX_ANGULAR = 1.5;

type Drive = { vx: number; vy: number; vyaw: number };

const STILL: Drive = { vx: 0, vy: 0, vyaw: 0 };

export default function Teleop() {
  const video = useRef<HTMLVideoElement | null>(null);
  const session = useRef<Session | null>(null);
  const drive = useRef<Drive>(STILL);

  const [phase, setPhase] = useState<Phase>('idle');
  const [detail, setDetail] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<RobotState | null>(null);
  /** What the video is, and how far off upright the camera is mounted. Null
   *  until the robot says, and the picture is left unturned until it does —
   *  guessing from the aspect ratio gets a 180° mount wrong every time. */
  const [info, setInfo] = useState<VideoInfo | null>(null);

  useEffect(() => {
    const pause = () => {
      drive.current = STILL;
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

  // Ask the robot where it is, over the transport that works regardless.
  useEffect(() => {
    void netStatus()
      .then((s) => {
        if (s.ip4) setAddress(s.ip4);
        else setError('The robot is not on a network, so there is nothing to connect to.');
      })
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    return () => {
      session.current?.close();
      session.current = null;
    };
  }, []);

  /** **Open it on arrival**, because getting here is the ask.
   *
   * This screen is reached by pressing "drive it". A Connect button in front
   * of the video was a second press for something already asked for, and the
   * first thing it showed was a black rectangle with no obvious reason for
   * being black.
   *
   * Once, and only once: a manual disconnect stays disconnected, which is why
   * this is a ref rather than a condition on `phase`.
   */
  const opened = useRef(false);
  useEffect(() => {
    if (!address || opened.current) return;
    opened.current = true;
    void connect();
  }, [address]);

  // `connect` awaits a permission dialog, which can outlast the screen.
  const mounted = useRef(true);
  // Set on mount too: StrictMode's second mount must see it true again (see Drive.tsx).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The repeat loop. It runs whenever a session is open and sends whatever the
  // current twist is — including zeros, which is what stops the robot promptly
  // rather than waiting for the deadman to notice.
  useEffect(() => {
    if (phase !== 'connected') return;
    // Ask for state once the channel is up. Five a second is enough to know
    // the robot has fallen and not enough to be a telemetry recorder.
    void subscribeLine(5).then((line) => session.current?.send(line));
    // And ask how the camera is mounted. `mediad` pushes this too, but only as
    // a courtesy that loses the race with the channel opening about as often
    // as it wins it.
    void videoLine().then((line) => session.current?.send(line));
    const timer = setInterval(() => {
      const { vx, vy, vyaw } = drive.current;
      void moveLine(vx, vy, vyaw).then((line) => session.current?.send(line));
    }, REPEAT_MS);
    return () => clearInterval(timer);
  }, [phase]);

  async function connect() {
    if (!address) return;
    setDetail(null);
    // Before the session exists: the permission dialog hides the page, and hiding closes the
    // session (the visibility effect above). See `ensureLocalNetwork`.
    try {
      await ensureLocalNetwork();
    } catch (e) {
      setDetail(String(e));
      setPhase('failed');
      return;
    }
    if (!mounted.current) return;
    const s = new Session(address, {
      onPhase: (p, d) => {
        if (p !== 'connected') drive.current = STILL;
        setPhase(p);
        if (d) setDetail(d);
      },
      onStream: (stream) => {
        if (video.current) video.current.srcObject = stream;
      },
      onLine: (value) => {
        // Three kinds of line arrive here. `robot.state` streams once
        // subscribed; `media.video` arrives either as `mediad`'s courtesy push
        // or as the answer to the question above, which has an id and a
        // `result` rather than a method — both say the same thing, and a peer
        // that handled only one of them would show a sideways picture whenever
        // the push lost its race.
        //
        // Which is what happened: the session used to hand over id-less lines
        // only, so the answer was dropped and the push was the sole source of
        // a number `mediad` itself calls best-effort.
        const line = value as {
          method?: string;
          params?: unknown;
          result?: unknown;
        };
        if (line?.method === 'robot.state' && line.params) {
          setState(line.params as RobotState);
        } else if (line?.method === 'media.video' && line.params) {
          setInfo(line.params as VideoInfo);
        } else if (line?.result && (line.result as VideoInfo).rotate !== undefined) {
          setInfo(line.result as VideoInfo);
        }
      },
    });
    session.current = s;
    s.connect();
  }

  function disconnect() {
    // Send one stop on the way out. Not because the robot needs it — the
    // deadman covers a link that simply stops — but because it is immediate
    // and costs nothing.
    void stopLine().then((line) => session.current?.send(line));
    drive.current = STILL;
    session.current?.close();
    session.current = null;
    setPhase('idle');
  }

  /** The stick, in the robot's terms.
   *
   * Up is forward and right is a right turn, which is `vyaw` negated: the
   * protocol is right-handed with positive yaw turning *left*, and that
   * convention is written down once in `duck-ipc-proto` precisely so every
   * consumer stops deciding it for itself.
   *
   * `vy` — strafing — is deliberately unmapped. One stick cannot ask for three
   * axes, and turning while walking is what driving a duck across a room
   * actually needs.
   */
  function steer(v: Vector) {
    const forward = v.y >= 0 ? MAX_LINEAR : MAX_LINEAR_BACKWARD;
    drive.current = { vx: v.y * forward, vy: 0, vyaw: -v.x * MAX_ANGULAR };
  }

  const live = phase === 'connected';

  // The picture the right way up, in the robot's own words. A quarter turn
  // swaps the box's axes; 16:9 stands in until the robot has said, and nothing
  // is rotated on a guess — a 180° mount is indistinguishable from an upright
  // one from this side, which is why the robot is asked at all.
  const mount = info ? ((info.rotate % 360) + 360) % 360 : 0;
  const quarter = mount === 90 || mount === 270;
  const [uw, uh] = info
    ? quarter
      ? [info.height, info.width]
      : [info.width, info.height]
    : [16, 9];

  return (
    <>
      <div
        className="viewport"
        style={{
          aspectRatio: `${uw} / ${uh}`,
          // A portrait picture is capped by height rather than filling the
          // column, or a tall frame pushes the stick and everything under it
          // off the screen.
          width: uh > uw ? `calc(min(70vh, 80vw) * ${uw} / ${uh})` : '100%',
        }}
      >
        <video
          ref={video}
          className={`stream${mount ? ` turn${mount}` : ''}`}
          autoPlay
          playsInline
          muted
          // Without this iOS opens video full-screen on play, which takes the
          // controls off the screen at the moment they are wanted.
          controls={false}
        />
        {/* Over the picture rather than under it: the thing being steered is
            what you need to look at while steering. */}
        <Joystick onChange={steer} disabled={!live} />
      </div>

      <p className={`sub link-${live ? 'up' : phase === 'failed' ? 'down' : 'connecting'}`}>
        {phase === 'idle' && (address ? `ready — ${address}` : 'asking the robot where it is…')}
        {phase === 'signalling' && 'reaching the robot…'}
        {phase === 'negotiating' && 'negotiating…'}
        {phase === 'connected' && `live — ${address}`}
        {phase === 'closed' && 'the robot closed the session'}
        {phase === 'failed' && 'could not connect'}
      </p>
      {detail && <p className="sub">{detail}</p>}
      {error && <p className="error">{error}</p>}

      {live ? (
        <button onClick={disconnect}>Disconnect</button>
      ) : (
        <button onClick={() => void connect()} disabled={!address}>
          Connect
        </button>
      )}

      {live && state && (
        <p className="robot">
          {/* Fallen first, because it is the one fact that changes what the
              person holding the phone should do next. */}
          {state.safety.fallen && <strong className="bad">it has fallen over</strong>}
          {!state.safety.fallen && state.safety.limp && <strong>limp</strong>}
          {!state.safety.fallen && !state.safety.limp && <strong className="ok">upright</strong>}
          <br />
          {state.policy} · {state.loop.hz.toFixed(0)} Hz
          {state.loop.missed > 0 && ` · ${state.loop.missed} missed`}
          {state.move.limited_by && state.move.limited_by.length > 0 && (
            <>
              <br />
              {/* What the robot did rather than what was asked: a twist clamped
                  by a limit is the robot disagreeing, and silently showing the
                  request would hide that. */}
              limited by {state.move.limited_by.join(', ')}
            </>
          )}
        </p>
      )}

      {live && (
        <p className="sub">
          It moves while the stick is held and stops the moment you let go. If
          the link drops the robot stops by itself — it is waiting to be told to
          keep going, not told to stop. This is not an emergency stop.
        </p>
      )}

    </>
  );
}
