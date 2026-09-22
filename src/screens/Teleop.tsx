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
  moveLine,
  netStatus,
  rebootMotorsLine,
  REBOOT_MOTORS_ID,
  stopLine,
  subscribeLine,
  videoLine,
  type Intent,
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
  /** The servo reboot has been asked for and is waiting on a yes. Its own
   *  state rather than a `confirm()`, which on a phone is a system dialog over
   *  the one thing the person needs to be looking at while they answer. */
  const [asking, setAsking] = useState(false);
  /** What the robot said about it, in its words. Null until asked. */
  const [servos, setServos] = useState<string | null>(null);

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
    connect();
  }, [address]);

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

  function connect() {
    if (!address) return;
    setDetail(null);
    // What a previous session's servos did is not news about this one's.
    setServos(null);
    const s = new Session(address, {
      onPhase: (p, d) => {
        setPhase(p);
        // A question asked of a robot this session can no longer reach is not
        // a question any more. Closed rather than left open, or reconnecting
        // brings back a confirm nobody is still in the middle of.
        if (p !== 'connected') setAsking(false);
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
          id?: unknown;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        // **By id first**, because that is the only thing that identifies a
        // servo reboot's answer. `media.video`'s can be told by its shape —
        // nothing else carries `rotate` — but an `IntentResult` is two
        // optional fields, and a reply matched by shape would be a reply
        // matched by luck.
        if (line?.id === REBOOT_MOTORS_ID) {
          if (line.error) {
            setServos(line.error.message ?? 'the robot refused it');
            return;
          }
          const said = line.result as Intent | undefined;
          setServos(
            said?.reason ??
              (said?.accepted === false
                ? 'the robot refused it'
                : 'servos rebooted — they are limp, so stand it up again'),
          );
        } else if (line?.method === 'robot.state' && line.params) {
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
    setAsking(false);
    session.current?.close();
    session.current = null;
    setPhase('idle');
  }

  /** Reboot the servos, which is the way back from a latched joint.
   *
   * **Nothing is awaited and nothing is retried**, the same as every other
   * line on this channel: the send is dropped if the channel is not open, and
   * the robot's answer arrives through `onLine` under the id
   * `teleop.rs` fixed. A reboot that silently retried would be a robot dropped
   * twice.
   *
   * The twist is zeroed first. The repeat loop keeps sending whatever the
   * stick last said, and a robot that comes back limp does not need a walk
   * request waiting for it — the joystick recentres on release anyway, but
   * "the robot is about to fall over" is not the moment to rely on that.
   */
  function rebootMotors() {
    setAsking(false);
    drive.current = STILL;
    setServos('asking…');
    void rebootMotorsLine().then((line) => session.current?.send(line));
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
        <button onClick={connect} disabled={!address}>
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

      {/* ── the way back from a latched servo ────────────────────────────────
          Last on the screen, behind a question, and only while the session is
          live. All three are the same argument.

          A servo that has overloaded, overheated or been shocked latches its
          torque off and stays that way until it is power-cycled — so a robot
          with one tripped leg stands up on the others and nothing on the
          health screen will fix it. This is the only thing in the app that
          clears it, which is why it is worth a button at all.

          It is also the only button here that drops a standing robot: torque
          goes off on every joint before the servos are cycled. `btd` refuses
          the call over Bluetooth for exactly that — "a servo bus cycled while
          the robot is standing is the same fall by another route" — and
          `mediad` permits it because the peer has the camera. The video is
          therefore the *condition*, not the setting: showing this where the
          picture is not is showing it where that reasoning does not hold. */}
      {live &&
        (asking ? (
          <div className="ask">
            <h2>reboot the servos?</h2>
            <p className="sub">
              Torque comes off every joint first, so <strong>it will drop</strong>{' '}
              — hold it, or put it down, before you say yes. The servos come
              back limp with any latched overload or overheat cleared, and it
              has to be stood up again from the moves screen afterwards.
            </p>
            <button className="danger" onClick={rebootMotors}>
              Reboot them
            </button>
            <button className="quiet" onClick={() => setAsking(false)}>
              leave them alone
            </button>
          </div>
        ) : (
          <button
            className="quiet"
            onClick={() => {
              setServos(null);
              setAsking(true);
            }}
          >
            Reboot the servos
          </button>
        ))}
      {/* Kept after the question closes: the answer is the only evidence the
          tap did anything, and the robot going limp looks the same as a robot
          that was already limp. */}
      {servos && <p className="sub">{servos}</p>}

    </>
  );
}
