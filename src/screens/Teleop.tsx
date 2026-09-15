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

/** How often a held control repeats its twist, in ms. Ten a second is well
 *  inside the deadman's patience and nowhere near a rate worth worrying about
 *  on a datachannel. */
const REPEAT_MS = 100;

/** Metres per second, and radians per second. Deliberately gentle: this is a
 *  phone with no force feedback being used by somebody looking at a video with
 *  a few hundred milliseconds of lag in it. */
const SPEED = 0.15;
const TURN = 0.6;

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

  /** Held controls: press starts asking, release stops. Pointer events rather
   *  than click, so lifting a finger off the screen is a release — including
   *  when it slides off the button first. */
  function hold(next: Drive) {
    return {
      onPointerDown: () => {
        drive.current = next;
      },
      onPointerUp: () => {
        drive.current = STILL;
      },
      onPointerLeave: () => {
        drive.current = STILL;
      },
      onPointerCancel: () => {
        drive.current = STILL;
      },
    };
  }

  const live = phase === 'connected';

  return (
    <>
      <h2>video</h2>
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
        <>
          <h2>drive</h2>
          <p className="sub">
            It moves while a button is held and stops when you let go. If the
            link drops, the robot stops by itself — it is waiting to be told to
            keep going, not told to stop.
          </p>
          <div className="pad">
            <span />
            <button {...hold({ ...STILL, vx: SPEED })}>▲</button>
            <span />
            <button {...hold({ ...STILL, vyaw: TURN })}>◀</button>
            <button {...hold(STILL)}>■</button>
            <button {...hold({ ...STILL, vyaw: -TURN })}>▶</button>
            <span />
            <button {...hold({ ...STILL, vx: -SPEED })}>▼</button>
            <span />
          </div>
          <p className="sub">
            This is not an emergency stop. The robot's own deadman is what stops
            it when nothing is driving it, and that works whether or not this
            app is still there.
          </p>
        </>
      )}
    </>
  );
}
