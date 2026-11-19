/**
 * Driving: the duck's eye full screen, in landscape, with a stick under each
 * thumb.
 *
 * Opened by *Drive my duck* on the home screen. **Landscape, whatever way the
 * phone is held**: held upright, the page is drawn turned a quarter (`App.css`,
 * `.drive-land`), which is what tells somebody to turn the phone; held on its
 * side, the web view turns with it and the page is drawn straight.
 *
 * - **Left stick walks, right stick looks around** — the gamepad's
 *   *head + move* mode (`pad-map`, `Mode::HeadDrive`), with its defaults:
 *   left up/down is forward and back, left sideways turns, no strafing; right
 *   sideways turns the head, right up/down tilts it, each up to 2.5 rad
 *   through the pad's `[pad_head] expo` curve, so the middle of the stick is
 *   fine control. Let go and the head comes back to the middle, as on the pad.
 *   Twists and head targets go over the datachannel every 100 ms and are never
 *   awaited: the deadman in `robotd` stops the duck when they stop arriving,
 *   so a lifted thumb, a dropped link and a closed app all stop it the same
 *   way. The head is only sent in Walk: the duck on its own aims it itself.
 * - **Walk / Autonomous** are the home screen's two modes, switched here over
 *   the datachannel (`teleop_mode`) and lit by what `robot.state` says, never
 *   by the tap. The sticks drive only in Walk — the duck on its own under a
 *   stick is two drivers on one pair of legs.
 * - **The banner** says what stands between the sticks and the duck walking
 *   (sitting, standing still, on its own), and is the button that fixes the
 *   first two.
 * - *Say*, the light and the photo are what they are on the home screen.
 *   The photo and the light sit over the left stick; over the right, *Sit*
 *   (or *Stand*, the same latch) and *Pick*, the ground-pick skill the pad has
 *   on A.
 *
 * Leaving stops the sticks and leaves the mode as it is.
 */

import { useEffect, useRef, useState } from 'react';
import {
  ensureLocalNetwork,
  headLine,
  MODE_ID_BASE,
  MODE_ORDER,
  modeLine,
  moveLine,
  netStatus,
  photoTake,
  robotDo,
  PLAY_OVER_BLE_SINCE,
  robotGreeting,
  robotMode,
  robotPlay,
  robotPolicies,
  robotSound,
  startDriving,
  stopLine,
  subscribeLine,
  videoLine,
  type ModeNow,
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
/** `[pad_head]`'s defaults: full stick is this far, radians, and `expo` bends
 *  the stick so half of it is 28 % of the travel. */
const HEAD_MAX = 2.5;
const HEAD_EXPO = 0.6;
const shapeHead = (v: number) => v * (1 - HEAD_EXPO) + v * v * v * HEAD_EXPO;

const SOUNDS: { tag: SoundTag; label: string }[] = [
  { tag: 'chirp', label: 'Quack!' },
  { tag: 'greet', label: 'Hello' },
  { tag: 'inquire', label: 'Huh?' },
  { tag: 'coo', label: 'Coo' },
  { tag: 'alarm', label: 'Honk' },
];

/** Where each sound's bubble sits round Say, from its centre: a quarter and a
 *  bit of a circle opening down and to the left, into the picture, since
 *  Say is in the top-right corner. No tails here — the arc is what says where
 *  they came from — and each slightly askew, like a sticker. */
const FAN_ACCENTS = ['var(--pink)', 'var(--cyan)', 'var(--orange)', 'var(--lilac)', 'var(--yellow)'];
const FAN_TILTS = [-4, 3, -3, 4, -2];
const FAN = [180, 205, 230, 255, 280].map((deg, i) => {
  const r = (deg * Math.PI) / 180;
  return {
    x: Math.round(Math.cos(r) * 100),
    y: Math.round(-Math.sin(r) * 100),
    accent: FAN_ACCENTS[i],
    tilt: FAN_TILTS[i],
  };
});

/** The games `robot.state` reports, which Walk switches off. */
const GAMES_ON: {
  mode: PlayMode;
  /** On, by the video's `robot.state`… */
  on: (s: RobotState) => boolean;
  /** …or by `robot.mode` over Bluetooth, when there is no video. */
  fromMode: (m: ModeNow) => boolean;
}[] = [
  { mode: 'laser', on: (s) => !!s.laser, fromMode: (m) => !!m.laser },
  { mode: 'soccer_auto', on: (s) => !!s.soccer, fromMode: (m) => !!m.soccer?.active },
  { mode: 'autonomous', on: (s) => !!s.autonomous, fromMode: (m) => !!m.autonomous },
  { mode: 'theremin', on: (s) => !!s.theremin, fromMode: (m) => !!m.theremin },
];

export default function Drive({ onBack }: { onBack: () => void }) {
  const video = useRef<HTMLVideoElement | null>(null);
  const session = useRef<Session | null>(null);
  const mounted = useRef(true);
  /** Each stick's half of the twist. */
  const ahead = useRef(0);
  const turn = useRef(0);
  /** The right stick: where the head looks, −1..1 each way. */
  const look = useRef({ x: 0, y: 0 });
  /** Whether the sticks drive right now, for the timer that sends them. */
  const steering = useRef(false);

  const [phase, setPhase] = useState<Phase>('idle');
  const [address, setAddress] = useState<string | null>(null);
  const [state, setState] = useState<RobotState | null>(null);
  const [info, setInfo] = useState<VideoInfo | null>(null);
  const [sitting, setSitting] = useState<boolean | null>(null);
  const [asking, setAsking] = useState<PlayMode[]>([]);
  const [lit, setLit] = useState(false);
  /** `robot.mode`, over Bluetooth: which game is on when there is no video. */
  const [modeNow, setModeNow] = useState<ModeNow | null>(null);
  /** The robot's API version: whether its `btd` takes the modes over Bluetooth. */
  const [api, setApi] = useState<number | null>(null);
  /** Held upright, the page is drawn turned a quarter (`App.css`), and the
   *  sticks have to know to read the finger the same way. */
  const [upright, setUpright] = useState(() => window.matchMedia('(orientation: portrait)').matches);
  /** `robot.policies().enabled`, over Bluetooth: the policy is driving. */
  const [driving, setDriving] = useState<boolean | null>(null);
  const [talking, setTalking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    const pause = () => {
      ahead.current = 0;
      turn.current = 0;
      look.current = { x: 0, y: 0 };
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

  useEffect(() => {
    void robotGreeting()
      .then((g) => setApi(g?.api_version ?? null))
      .catch(() => setApi(null));
    const portrait = window.matchMedia('(orientation: portrait)');
    const flip = () => setUpright(portrait.matches);
    portrait.addEventListener('change', flip);
    return () => portrait.removeEventListener('change', flip);
  }, []);

  // A mode asked over the video and never answered — an older robot, a
  // dropped channel — must not grey the tabs for good.
  useEffect(() => {
    if (asking.length === 0) return;
    const timer = window.setTimeout(() => setAsking([]), 5000);
    return () => window.clearTimeout(timer);
  }, [asking]);

  // What the duck said fades after a few seconds: the banner is for what
  // stands in the way now, not for the last thing that happened.
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), 3500);
    return () => window.clearTimeout(timer);
  }, [said]);

  async function readSitting() {
    try {
      const p = await robotPolicies();
      setSitting(p.sitting ?? null);
      setDriving(p.enabled);
    } catch {
      // The next read will do.
    }
    // And which game is on, over Bluetooth: what lights the tabs while the
    // video, and with it `robot.state`, is not there.
    try {
      setModeNow(await robotMode());
    } catch {
      setModeNow(null);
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
      if (steering.current) {
        // Right is a right turn and up is up — both negated, as the pad does.
        const { x, y } = look.current;
        const pitch = -shapeHead(y) * HEAD_MAX;
        const yaw = -shapeHead(x) * HEAD_MAX;
        void headLine(0, pitch, yaw, 0).then((line) => session.current?.send(line));
      }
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
          look.current = { x: 0, y: 0 };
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

  /** Switch a mode: over the video's datachannel when it is up, else over
   *  Bluetooth (`robot_play`), the way the home screen does — so the modes
   *  work before the video has connected, or without it. */
  function toggle(mode: PlayMode, on: boolean) {
    setSaid(null);
    setAsking((was) => [...was.filter((m) => m !== mode), mode]);
    if (phase === 'connected') {
      void modeLine(mode, on).then((line) => session.current?.send(line));
      return;
    }
    void (async () => {
      try {
        const reply = await robotPlay(mode, on);
        if (!reply.over_ble) setSaid('This duck switches modes over the video: wait for it to connect.');
        else if (!reply.accepted) setSaid(reply.reason ?? 'The duck said no.');
        else if (mode === 'flashlight') setLit((was) => !was);
        setModeNow(await robotMode());
      } catch (e) {
        setSaid(String(e));
      } finally {
        setAsking((was) => was.filter((m) => m !== mode));
      }
    })();
  }

  // By `robot.state` while the video is up, else by `robot.mode`.
  const playing = state
    ? GAMES_ON.filter((g) => g.on(state)).map((g) => g.mode)
    : modeNow
      ? GAMES_ON.filter((g) => g.fromMode(modeNow)).map((g) => g.mode)
      : [];
  const autonomous = playing.includes('autonomous');
  // Walk until the robot says a game is on: the frame and the tab show the
  // mode from the first frame, not only once `robot.state` has arrived.
  const walkOn = playing.length === 0;
  const live = phase === 'connected';
  const held = !!state && state.policy === 'held';
  const walking = live && !!state && !held && sitting !== true;
  const steers = walking && walkOn;
  /** The modes and the light can be switched: over the video when it is up,
   *  else over Bluetooth on a robot whose `btd` takes them (v67). Unknown
   *  version: let it try, the answer will say. */
  const switchable = live || api === null || api >= PLAY_OVER_BLE_SINCE;
  /** On its feet with the policy driving — what a one-shot skill needs. By the
   *  video's state when there is one, else by what Bluetooth says. */
  const upForSkills = live && state ? walking : driving === true && sitting !== true;
  steering.current = steers;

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

  /** Sit down, or stand back up: the one `sit_toggle` latch, as the pad's. */
  async function sitOrStand() {
    setBusy(true);
    setSaid(null);
    try {
      ahead.current = 0;
      turn.current = 0;
      const reply = await robotDo('sit_toggle');
      if (!reply.accepted) setSaid(reply.reason ?? 'It would not move.');
      await readSitting();
    } catch (e) {
      setSaid(String(e));
    } finally {
      setBusy(false);
    }
  }

  /** A one-shot skill, like the pad's A button for the ground pick. Refused
   *  with a reason when the policy is not driving or the duck lacks it. */
  async function skill(name: string, no: string) {
    setBusy(true);
    setSaid(null);
    try {
      const reply = await robotDo(name);
      if (!reply.accepted) setSaid(reply.reason ?? no);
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
        </div>

        <div className="land-mid">
          <div className="mode-tabs" role="group" aria-label="Mode">
            {tabs.map((t) => (
              <button
                key={t.key}
                className={`mode-tab${t.on ? ' on' : ''}`}
                style={{ '--accent': t.accent } as React.CSSProperties}
                aria-pressed={t.on}
                disabled={!switchable || asking.length > 0}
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

        {/* Say, top right: it fans the sounds out round itself, down and to
            the left, into the picture; a sound, or Say again, folds them away. */}
        <div className="say-anchor">
          {talking && <div className="burst-veil" onClick={() => setTalking(false)} />}
          <button
            className={`say land-say${talking ? ' open' : ''}`}
            aria-expanded={talking}
            onClick={() => setTalking((t) => !t)}
          >
            Say
          </button>
          {talking && (
            <div className="say-burst">
              {SOUNDS.map((s, i) => {
                const at = FAN[i % FAN.length];
                return (
                  <span
                    key={s.tag}
                    className="burst-spot"
                    style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
                  >
                    <button
                      className="say no-tail"
                      style={
                        {
                          animationDelay: `${i * 35}ms`,
                          '--accent': at.accent,
                          rotate: `${at.tilt}deg`,
                        } as React.CSSProperties
                      }
                      onClick={() => {
                        void robotSound(s.tag);
                        setTalking(false);
                      }}
                    >
                      {s.label}
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Over the left stick, the photo and the light; over the right, sitting
          down or getting up, and the ground pick. */}
      <div className="land-stick left">
        <div className="land-keys">
          <button className="land-key" aria-label="Take a photo" onClick={() => void snap()}>
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
              <circle cx="12" cy="13" r="4" />
            </svg>
          </button>
          <button
            className={`land-key${lit ? ' on' : ''}`}
            aria-label="Light"
            aria-pressed={lit}
            disabled={!switchable || asking.includes('flashlight')}
            onClick={() => toggle('flashlight', true)}
          >
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M7 3h10v4l-3 4v10h-4V11L7 7z" />
              <line x1="7" y1="7" x2="17" y2="7" />
              <line x1="12" y1="13" x2="12" y2="15" />
            </svg>
          </button>
        </div>
        <Joystick
          turned={upright}
          onChange={(v: Vector) => {
            ahead.current = v.y;
            turn.current = v.x;
          }}
          disabled={!steers}
        />
      </div>
      <div className="land-stick right">
        <div className="land-keys">
          <button
            className={`land-key word${sitting === true ? ' on' : ''}`}
            aria-pressed={sitting === true}
            disabled={busy || sitting === null}
            onClick={() => void sitOrStand()}
          >
            {sitting === true ? 'Stand' : 'Sit'}
          </button>
          <button
            className="land-key word"
            disabled={busy || !upForSkills}
            onClick={() => void skill('ground_pick', 'It would not pick.')}
          >
            Pick
          </button>
        </div>
        <Joystick turned={upright} onChange={(v: Vector) => (look.current = v)} disabled={!steers} />
      </div>
    </div>
  );
}
