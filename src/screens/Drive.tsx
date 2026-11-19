/**
 * Driving: the duck's eye full screen, in landscape, with a stick under each
 * thumb.
 *
 * Opened by *Drive my duck* on the home screen. **Landscape, whatever way the
 * phone is held**: held upright, the page is drawn turned a quarter (`App.css`,
 * `.drive-land`), which is what tells somebody to turn the phone; held on its
 * side, the web view turns with it and the page is drawn straight.
 *
 * - **Left stick: forward and back. Right stick: turn.** Each reads one axis,
 *   as a pad's would; strafing (`vy`) is left unmapped, as on `Teleop`.
 *   Twists go over the datachannel every 100 ms and are never awaited: the
 *   deadman in `robotd` stops the duck when they stop arriving, so a lifted
 *   thumb, a dropped link and a closed app all stop it the same way.
 * - **Walk / Autonomous** are the home screen's two modes, switched here over
 *   the datachannel (`teleop_mode`) and lit by what `robot.state` says, never
 *   by the tap. The sticks drive only in Walk — the duck on its own under a
 *   stick is two drivers on one pair of legs.
 * - **The banner** says what stands between the sticks and the duck walking
 *   (sitting, standing still, on its own), and is the button that fixes the
 *   first two.
 * - *Say*, the light and the photo are what they are on the home screen.
 *
 * Leaving stops the sticks and leaves the mode as it is.
 */

import { useEffect, useRef, useState } from 'react';
import {
  ensureLocalNetwork,
  MODE_ID_BASE,
  MODE_ORDER,
  modeLine,
  moveLine,
  netStatus,
  photoTake,
  robotDo,
  robotPolicies,
  robotSound,
  startDriving,
  stopLine,
  subscribeLine,
  videoLine,
  type PlayMode,
  type RobotState,
  type SoundTag,
  type VideoInfo,
} from '../robot/api';
import { Session, type Phase } from '../robot/webrtc';
import Joystick, { type Vector } from './Joystick';

const REPEAT_MS = 100;
/** `padd`'s defaults, so the sticks ask for what the gamepad asks for. */
const MAX_LINEAR = 0.3;
const MAX_LINEAR_BACKWARD = 0.3;
const MAX_ANGULAR = 1.5;
const SITTING_POLL_MS = 2000;

const SOUNDS: { tag: SoundTag; label: string }[] = [
  { tag: 'chirp', label: 'Quack!' },
  { tag: 'greet', label: 'Hello' },
  { tag: 'inquire', label: 'Huh?' },
  { tag: 'coo', label: 'Coo' },
  { tag: 'alarm', label: 'Honk' },
];

/** The games `robot.state` reports, which Walk switches off. */
const GAMES_ON: { mode: PlayMode; on: (s: RobotState) => boolean }[] = [
  { mode: 'laser', on: (s) => !!s.laser },
  { mode: 'soccer_auto', on: (s) => !!s.soccer },
  { mode: 'autonomous', on: (s) => !!s.autonomous },
  { mode: 'theremin', on: (s) => !!s.theremin },
];

export default function Drive({ onBack }: { onBack: () => void }) {
  const video = useRef<HTMLVideoElement | null>(null);
  const session = useRef<Session | null>(null);
  const mounted = useRef(true);
  /** Each stick's half of the twist. */
  const ahead = useRef(0);
  const turn = useRef(0);

  const [phase, setPhase] = useState<Phase>('idle');
  const [address, setAddress] = useState<string | null>(null);
  const [state, setState] = useState<RobotState | null>(null);
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [sitting, setSitting] = useState<boolean | null>(null);
  const [asking, setAsking] = useState<PlayMode[]>([]);
  const [lit, setLit] = useState(false);
  const [talking, setTalking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    const pause = () => {
      ahead.current = 0;
      turn.current = 0;
      session.current?.close();
    };
    const visibility = () => {
      if (document.hidden) pause();
    };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pause);
    void netStatus()
      .then((s) => (s.ip4 ? setAddress(s.ip4) : setSaid('This duck is not on wifi, so there is no video.')))
      .catch((e) => setSaid(String(e)));
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pause);
      void stopLine().then((line) => session.current?.send(line));
      session.current?.close();
      session.current = null;
    };
  }, []);

  useEffect(() => {
    if (address) void connect();
  }, [address]);

  async function readSitting() {
    try {
      setSitting((await robotPolicies()).sitting ?? null);
    } catch {
      // The next read will do.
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
      const vx = ahead.current * (ahead.current >= 0 ? MAX_LINEAR : MAX_LINEAR_BACKWARD);
      const vyaw = -turn.current * MAX_ANGULAR;
      void moveLine(vx, 0, vyaw).then((line) => session.current?.send(line));
    }, REPEAT_MS);
    return () => clearInterval(timer);
  }, [phase]);

  async function connect() {
    if (!address) return;
    session.current?.close();
    try {
      await ensureLocalNetwork();
    } catch {
      setPhase('failed');
      return;
    }
    if (!mounted.current) return;
    const s = new Session(address, {
      onPhase: (p) => {
        if (p !== 'connected') {
          ahead.current = 0;
          turn.current = 0;
        }
        setPhase(p);
      },
      onStream: (stream) => {
        if (video.current) video.current.srcObject = stream;
      },
      onLine: (value) => {
        const line = value as { method?: string; params?: unknown; result?: unknown };
        if (line?.method === 'robot.state' && line.params) setState(line.params as RobotState);
        else if (line?.method === 'media.video' && line.params) setInfo(line.params as VideoInfo);
        else if (line?.result && (line.result as VideoInfo).rotate !== undefined)
          setInfo(line.result as VideoInfo);
        else answered(value);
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
    if (line.error) setSaid(line.error.message ?? 'The duck said no.');
    else if (line.result?.accepted === false) setSaid(line.result.reason ?? 'The duck said no.');
    else if (mode === 'flashlight') setLit((was) => !was);
  }

  function toggle(mode: PlayMode, on: boolean) {
    setSaid(null);
    setAsking((was) => [...was.filter((m) => m !== mode), mode]);
    void modeLine(mode, on).then((line) => session.current?.send(line));
  }

  const playing = state ? GAMES_ON.filter((g) => g.on(state)).map((g) => g.mode) : [];
  const autonomous = playing.includes('autonomous');
  const walkOn = !!state && playing.length === 0;
  const live = phase === 'connected';
  const held = !!state && state.policy === 'held';
  const walking = live && !!state && !held && sitting !== true;
  const steers = walking && walkOn;

  function walk() {
    for (const mode of playing) toggle(mode, false);
  }

  function goAutonomous() {
    for (const mode of playing) if (mode !== 'autonomous') toggle(mode, false);
    if (!autonomous) toggle('autonomous', true);
  }

  /** Up and walking, from seated or standing still. */
  async function getUp() {
    setBusy(true);
    setSaid(null);
    try {
      const now = (await robotPolicies()).sitting === true;
      const reply = now ? await robotDo('sit_toggle') : await startDriving();
      if (!reply.accepted) setSaid(reply.reason ?? 'It would not get up.');
      await readSitting();
    } catch (e) {
      setSaid(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function snap() {
    setSaid(null);
    try {
      const reply = await photoTake();
      setSaid(reply.accepted ? 'Smile! It counts down with its light.' : (reply.reason ?? 'It would not take a photo.'));
    } catch (e) {
      setSaid(String(e));
    }
  }

  const tabs = [
    { key: 'walk', label: 'Walk', accent: 'var(--yellow)', on: walkOn, act: walk, wait: false },
    {
      key: 'autonomous',
      label: 'Autonomous',
      accent: 'var(--orange)',
      on: autonomous,
      act: goAutonomous,
      wait: asking.includes('autonomous'),
    },
  ];
  const accent = tabs.find((t) => t.on)?.accent ?? 'var(--paper)';

  /** What stands between the sticks and the duck, and the tap that fixes it. */
  const banner: { text: string; fix?: () => void } | null = said
    ? { text: said }
    : !live
      ? phase === 'failed' || phase === 'closed' || phase === 'idle'
        ? { text: 'No video · tap to try again', fix: () => void connect() }
        : { text: 'Connecting to its eye…' }
      : state?.safety.fallen
        ? { text: 'Fallen over · tap to get up', fix: () => void getUp() }
        : autonomous
          ? { text: 'On its own · sticks off' }
          : sitting === true
            ? { text: busy ? 'Getting up…' : 'Sitting · tap to stand up', fix: () => void getUp() }
            : held
              ? { text: busy ? 'Getting up…' : 'Standing still · tap to walk', fix: () => void getUp() }
              : null;

  const mount = info ? ((info.rotate % 360) + 360) % 360 : 0;

  return (
    <div className="drive-land" style={{ '--accent': accent } as React.CSSProperties}>
      <video
        ref={video}
        className={`stream land-stream${mount ? ` turn${mount}` : ''}`}
        autoPlay
        playsInline
        muted
        controls={false}
      />

      <div className="land-top">
        <div className="land-left">
          <button className="land-key" aria-label="Back" onClick={onBack}>
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </button>
          <button className={`say land-say${talking ? ' open' : ''}`} onClick={() => setTalking((t) => !t)}>
            Say
          </button>
          {talking && (
            <div className="land-sounds">
              {SOUNDS.map((s) => (
                <button key={s.tag} className="say" onClick={() => void robotSound(s.tag)}>
                  {s.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="land-mid">
          <div className="mode-tabs" role="group" aria-label="Mode">
            {tabs.map((t) => (
              <button
                key={t.key}
                className={`mode-tab${t.on ? ' on' : ''}`}
                style={{ '--accent': t.accent } as React.CSSProperties}
                aria-pressed={t.on}
                disabled={!live || asking.length > 0}
                onClick={t.act}
              >
                <span className="mode-square" aria-hidden />
                {t.wait ? '…' : t.label}
              </button>
            ))}
          </div>
          {banner &&
            (banner.fix ? (
              <button className="land-banner" disabled={busy} onClick={banner.fix}>
                {banner.text}
              </button>
            ) : (
              <p className="land-banner">{banner.text}</p>
            ))}
        </div>

        <button
          className={`land-key${lit ? ' on' : ''}`}
          aria-label="Light"
          aria-pressed={lit}
          disabled={!live || asking.includes('flashlight')}
          onClick={() => toggle('flashlight', true)}
        >
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M7 3h10v4l-3 4v10h-4V11L7 7z" />
            <line x1="7" y1="7" x2="17" y2="7" />
            <line x1="12" y1="13" x2="12" y2="15" />
          </svg>
        </button>
      </div>

      <div className="land-stick left">
        <Joystick onChange={(v: Vector) => (ahead.current = v.y)} disabled={!steers} />
      </div>
      <button className="land-snap" aria-label="Take a photo" onClick={() => void snap()}>
        <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
          <circle cx="12" cy="13" r="4" />
        </svg>
      </button>
      <div className="land-stick right">
        <Joystick onChange={(v: Vector) => (turn.current = v.x)} disabled={!steers} />
      </div>
    </div>
  );
}
