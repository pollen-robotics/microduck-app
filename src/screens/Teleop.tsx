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
import { moveLine, netStatus, stopLine, subscribeLine, type RobotState } from '../robot/api';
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

  // The repeat loop. It runs whenever a session is open and sends whatever the
  // current twist is — including zeros, which is what stops the robot promptly
  // rather than waiting for the deadman to notice.
  useEffect(() => {
    if (phase !== 'connected') return;
    // Ask for state once the channel is up. Five a second is enough to know
    // the robot has fallen and not enough to be a telemetry recorder.
    void subscribeLine(5).then((line) => session.current?.send(line));
    const timer = setInterval(() => {
      const { vx, vy, vyaw } = drive.current;
      void moveLine(vx, vy, vyaw).then((line) => session.current?.send(line));
    }, REPEAT_MS);
    return () => clearInterval(timer);
  }, [phase]);

  function connect() {
    if (!address) return;
    setDetail(null);
    const s = new Session(address, {
      onPhase: (p, d) => {
        setPhase(p);
        if (d) setDetail(d);
      },
      onStream: (stream) => {
        if (video.current) video.current.srcObject = stream;
      },
      onNotification: (value) => {
        // `robot.state` is what streams down this channel once subscribed.
        const line = value as { method?: string; params?: RobotState };
        if (line?.method === 'robot.state' && line.params) setState(line.params);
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

  return (
    <>
      <div className="viewport">
        <video
          ref={video}
          className="stream"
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

    </>
  );
}
