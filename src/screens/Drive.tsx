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
 * - **The modes** (`ModeTabs.tsx`): Walking and Autonomous, and with the
 *   accessory pack Soccer, Laser and Roller too. Switched here over the
 *   datachannel (`teleop_mode`) and lit by what `robot.state` says, never by
 *   the tap; starting one stops the other. **The sticks work in every
 *   mode**, to take the duck back: in laser and soccer a stick off centre
 *   wins and the game has the legs again once it is let go (`robotd`); the
 *   duck on its own yields only to the gamepad (`autod`), so touching a stick
 *   switches it off.
 *   Roller (`robot.setMode`) first says to put the rollers on (or, leaving
 *   it, to take them off), the policy stopped while that popup is open;
 *   Cancel, and it drives on in the mode it was in.
 * - **The banner** says what stands between the sticks and the duck walking
 *   (sitting, standing still, on its own), and is the button that fixes the
 *   first two.
 * - *Say*, the light and the photo are what they are on the home screen.
 *   The photo and the light sit over the left stick; over the right, *Sit*
 *   (or *Stand*, the same latch) and *Pick*, the ground-pick skill the pad has
 *   on A.
 * - *Stop* (or *Start*) over the left stick, in every mode: the policy
 *   stopped where the duck stands, as on the home screen.
 * - **On rollers** the controls are the pad's roller ones: the left stick
 *   forward and back, the right one turns, no head; *Crouch* (the skill the
 *   ground-pick slot holds on wheels) in place of Sit and Pick, and the light
 *   without the photo.
 *
 * Leaving stops the sticks and leaves the mode as it is.
 */

import { useEffect, useRef, useState } from 'react';
import {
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
  robotSetMode,
  robotSound,
  startDriving,
  stopDriving,
  stopLine,
  type ModeNow,
  type PlayMode,
  type RobotState,
  type SoundTag,
} from '../robot/api';
import { useVideo } from '../robot/video';
import { settle } from '../robot/settle';
import { flapBeak } from '../robot/beak';
import { useBack } from '../robot/backButton';
import Joystick, { type Vector } from './Joystick';
import ModeTabs, { MODE_LOOK, accentOf, driveModes, type ModeTab } from './ModeTabs';
import swapClip from '../assets/drive/roller-swap.mp4';
import swapPoster from '../assets/drive/roller-swap.png';
import unswapClip from '../assets/drive/roller-to-feet.mp4';
import unswapPoster from '../assets/drive/roller-to-feet.png';
import { MOCK_STEP } from '../devmock';

const REPEAT_MS = 100;
/** `padd`'s defaults, so the sticks ask for what the gamepad asks for. */
const MAX_LINEAR = 0.3;
const MAX_LINEAR_BACKWARD = 0.3;
const MAX_ANGULAR = 1.5;
const SITTING_POLL_MS = 2000;
/** `[pad_head]`'s defaults: full stick is this far, radians, and `expo` bends
 *  the stick so half of it is 28 % of the travel. */
const HEAD_MAX = 2.5;
/** **On rollers**, the pad's roller preset (`padd`): forward and brake a
 *  little faster than walking, turning gentler, no strafe — and no head, a
 *  policy input the roller network was not trained with. */
const ROLLER_FORWARD = 0.6;
const ROLLER_BACKWARD = 0.5;
const ROLLER_TURN = 0.3;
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

export default function Drive({
  onBack,
  pack,
}: {
  onBack: () => void;
  /** It came with the accessory pack: soccer, laser and roller are offered. */
  pack: boolean;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  /** Each stick's half of the twist. */
  const ahead = useRef(0);
  const turn = useRef(0);
  /** The right stick: where the head looks, −1..1 each way. */
  const look = useRef({ x: 0, y: 0 });
  /** Whether the sticks drive right now, for the timer that sends them. */
  const steering = useRef(false);
  /** Whether the right stick moves the head right now: also while it sits,
   *  where the legs stay put but the head is free. */
  const looking = useRef(false);
  /** A game is on: the sticks take over from it rather than stream. */
  const gaming = useRef(false);
  /** The duck on its own is on: a touched stick switches it off. */
  const onItsOwn = useRef(false);
  const takeOver = useRef(() => {});

  const [address, setAddress] = useState<string | null>(null);
  // The video connection the home screen already has open, if it does: the
  // picture carries straight on rather than reconnecting (`robot/video.ts`).
  const { phase, stream, state, info, send, retry, onLine } = useVideo(address);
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
  /** On its rollers (`robot.policies`' mode): switched by its card or the pad. */
  const [rolling, setRolling] = useState(false);
  /** The same, for the stick loop. */
  const onWheels = useRef(false);
  onWheels.current = rolling;
  /** Asking whether the rollers are on (`'on'`), or off before `off` starts. */
  const [wheels, setWheels] = useState<'on' | { off: ModeTab } | null>(() =>
    MOCK_STEP === 'roller' || MOCK_STEP === 'swap' ? 'on' : null,
  );

  // Android's back answers the rollers question with Not yet.
  useBack(wheels ? () => cancelWheels() : null, 2);
  const [talking, setTalking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    void netStatus()
      .then((s) => (s.ip4 ? setAddress(s.ip4) : setSaid('This duck is not on wifi, so there is no video.')))
      .catch((e) => setSaid(String(e)));
  }, []);

  useEffect(() => {
    if (video.current && video.current.srcObject !== stream) video.current.srcObject = stream;
  }, [stream]);

  // Leaving stops the sticks; the connection itself stays for the home screen.
  useEffect(() => () => void stopLine().then(send), [address]);

  // The answers to this page's mode requests come back on the shared channel.
  useEffect(() => onLine(answered), [address]);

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
      setRolling(p.mode === 'roller');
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
    if (phase !== 'connected') {
      ahead.current = 0;
      turn.current = 0;
      look.current = { x: 0, y: 0 };
      return;
    }
    // Ticks left to keep sending the centred sticks after a game's takeover,
    // so the release is heard; then quiet, and the game has the duck back.
    let releasing = 0;
    const timer = setInterval(() => {
      const { x, y } = look.current;
      // On rollers the left stick is forward and back only, the right one
      // turns, and the head is left alone.
      const wheeled = onWheels.current;
      const vx = wheeled
        ? ahead.current * (ahead.current >= 0 ? ROLLER_FORWARD : ROLLER_BACKWARD)
        : ahead.current * (ahead.current >= 0 ? MAX_LINEAR : MAX_LINEAR_BACKWARD);
      const vyaw = wheeled ? -x * ROLLER_TURN : -turn.current * MAX_ANGULAR;
      const touched = vx !== 0 || vyaw !== 0 || x !== 0 || y !== 0;
      // **Taking over a game.** Laser and soccer let a stick off centre win
      // and take the legs back when it is let go (`robotd`), so in a game the
      // sticks are sent only while touched — a stream of centred ones would
      // be a driver standing still in its way. The duck on its own yields to
      // the gamepad only, so touching a stick switches it off: you have it.
      if (gaming.current) {
        if (touched) {
          releasing = 3;
          if (onItsOwn.current) takeOver.current();
        } else if (releasing > 0) releasing -= 1;
        else return;
      }
      // Sitting, only the head: a walk line would be the legs asked to move.
      if (steering.current) void moveLine(vx, 0, vyaw).then(send);
      if (looking.current && !wheeled) {
        // Right is a right turn and up is up — both negated, as the pad does.
        const pitch = -shapeHead(y) * HEAD_MAX;
        const yaw = -shapeHead(x) * HEAD_MAX;
        void headLine(0, pitch, yaw, 0).then(send);
      }
    }, REPEAT_MS);
    return () => clearInterval(timer);
  }, [phase]);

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
      void modeLine(mode, on).then(send);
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
  /** Stopped here, for when the picture (and so `robot.state`) is not up. */
  const [stoppedHere, setStoppedHere] = useState(false);
  const stopped = state ? held : stoppedHere;

  /** Stop the policy, the duck standing where it is, or start it again: the
   *  home screen's Stop/Start, in every mode. */
  async function startStop() {
    const stop = !stopped;
    setBusy(true);
    setSaid(null);
    try {
      const reply = stop ? await stopDriving() : await startDriving();
      if (!reply.accepted)
        setSaid(reply.reason ?? (stop ? 'It would not stop.' : 'It would not start.'));
      else setStoppedHere(stop);
    } catch (e) {
      setSaid(String(e));
    } finally {
      setBusy(false);
    }
  }
  const walking = live && !!state && !held && sitting !== true;
  // The sticks work in every mode: in a game they take over (see the send
  // loop), which is how somebody gets the duck back if something goes wrong.
  const steers = walking;
  /** The head moves sitting down too; on rollers the right stick turns the
   *  wheels instead, which sitting does not allow. */
  const looks = live && !!state && !held && (sitting !== true || !rolling);
  /** The modes and the light can be switched: over the video when it is up,
   *  else over Bluetooth on a robot whose `btd` takes them (v67). Unknown
   *  version: let it try, the answer will say. */
  const switchable = live || api === null || api >= PLAY_OVER_BLE_SINCE;
  /** On its feet with the policy driving — what a one-shot skill needs. By the
   *  video's state when there is one, else by what Bluetooth says. */
  const upForSkills = live && state ? walking : driving === true && sitting !== true;
  steering.current = steers;
  looking.current = looks;
  gaming.current = !walkOn;
  onItsOwn.current = autonomous && !asking.includes('autonomous');
  takeOver.current = () => {
    onItsOwn.current = false;
    toggle('autonomous', false);
    setSaid('You have it: on its own is off.');
  };

  function walk() {
    for (const mode of playing) toggle(mode, false);
  }

  /** `mode` the only game on: the one that was on stops first. */
  function play(mode: PlayMode) {
    for (const was of playing) if (was !== mode) toggle(was, false);
    if (!playing.includes(mode)) toggle(mode, true);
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

  const tabs: ModeTab[] = driveModes(pack).map((key) => ({
    key,
    on:
      key === 'roller'
        ? rolling
        : key === 'walk'
          ? walkOn && !rolling
          : playing.includes(key as PlayMode),
    wait: asking.includes(key as PlayMode),
  }));
  const accent = accentOf(tabs, MODE_LOOK.walk.accent);

  function pick(t: ModeTab) {
    setSaid(null);
    // On or off the rollers: the duck stops where it stands while it is done
    // — a policy driving under hands fitting wheels is a duck that kicks —
    // and the popup says what to do. Cancel, and it walks on in the mode it
    // was in.
    if (t.key === 'roller') return askWheels(rolling ? { off: { key: 'walk', on: false } } : 'on');
    if (rolling) return askWheels({ off: t });
    if (t.key === 'walk' || t.on) return walk();
    play(t.key as PlayMode);
  }

  /** Open the rollers popup, the policy stopped while it is open. */
  function askWheels(what: 'on' | { off: ModeTab }) {
    setWheels(what);
    void stopDriving().catch(() => {});
  }

  /** Close it without changing anything: the policy driving again. */
  function cancelWheels() {
    setWheels(null);
    void startDriving().catch(() => {});
  }

  /** Change the drive mode, the rollers put on (or taken off). */
  async function shift(to: 'walk' | 'roller', then?: ModeTab) {
    setWheels(null);
    setBusy(true);
    try {
      const reply = await robotSetMode(to);
      if (!reply.accepted) {
        // Refused, it stays in the mode it was in, game and all — and drives again.
        setSaid(modeRefusal(reply.reason ?? 'It would not change mode.'));
        return;
      }
      if (to === 'roller') walk();
      setRolling(to === 'roller');
      await settle(
        robotPolicies,
        (p) => {
          setRolling(p.mode === 'roller');
          return p.mode === to;
        },
        { tries: 20, gap: 500 },
      );
      if (then && then.key !== 'walk') play(then.key as PlayMode);
    } catch (e) {
      setSaid(modeRefusal(String(e)));
    } finally {
      // Stopped for the popup: driving again, in whichever mode it is now.
      await startDriving().catch(() => {});
      setBusy(false);
    }
  }

  /** What stands between the sticks and the duck, and the tap that fixes it. */
  const banner: { text: string; fix?: () => void } | null = said
    ? { text: said }
    : !live
      ? phase === 'failed' || phase === 'closed' || phase === 'idle'
        ? { text: 'No video · tap to try again', fix: retry }
        : { text: 'Connecting to its eye…' }
      : state?.safety.fallen
        ? { text: 'Fallen over · tap to get up', fix: () => void getUp() }
        : autonomous
          ? { text: 'On its own · a stick takes over' }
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
          <ModeTabs tabs={tabs} disabled={!switchable || asking.length > 0} onPick={pick} />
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
                        void flapBeak(address);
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
          {!rolling && (
            <button className="land-key" aria-label="Take a photo" onClick={() => void snap()}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
                <circle cx="12" cy="13" r="4" />
              </svg>
            </button>
          )}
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
          <button
            className="land-key"
            aria-label={stopped ? 'Start' : 'Stop'}
            disabled={busy}
            onClick={() => void startStop()}
          >
            <span className={stopped ? 'start-mark' : 'stop-mark'} aria-hidden />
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
          {rolling ? (
            // On wheels the ground-pick slot holds the crouch, as the pad's B.
            <button
              className="land-key word wide"
              disabled={busy || !upForSkills}
              onClick={() => void skill('ground_pick', 'It would not crouch.')}
            >
              Crouch
            </button>
          ) : (
            <>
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
            </>
          )}
        </div>
        <Joystick
          turned={upright}
          onChange={(v: Vector) => (look.current = v)}
          disabled={rolling ? !steers : !looks}
        />
      </div>
      {wheels && (
        <div className="land-veil" onClick={cancelWheels}>
          <div
            className="land-ask how"
            role="dialog"
            aria-modal
            onClick={(e) => e.stopPropagation()}
          >
            {wheels === 'on' ? (
              <SwapHow
                clip={swapClip}
                poster={swapPoster}
                title="Put its rollers on"
                done="They're on"
                warning="For now, on rollers it cannot get back up by itself if it falls."
                onDone={() => void shift('roller')}
                onCancel={cancelWheels}
              >
                It stands still while you do. Push the latch on top of each foot forward and tip the
                foot off backwards; hook the roller at the back, press the front until it clicks.
                Left and right are not the same.
              </SwapHow>
            ) : (
              <SwapHow
                clip={unswapClip}
                poster={unswapPoster}
                framing="scale(1.2) translate(-3%, 8%)"
                title="Take its rollers off"
                done="They're off"
                warning="There is a left foot and a right foot: put each back on its own side."
                onDone={() => void shift('walk', wheels.off)}
                onCancel={cancelWheels}
              >
                It stands still while you do. Push the latch on top of each roller forward and tip it
                off backwards; hook the foot at the back, press the front until it clicks.
              </SwapHow>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Why the duck would not switch to or from rollers, in words to act on. A
 *  `btd` older than the route for `robot.setMode` (0.24.x) refuses it as "not
 *  available over Bluetooth", which is a duck to update, not a phone to fix. */
function modeRefusal(why: string): string {
  return /not available over Bluetooth|robot\.setMode/i.test(why)
    ? 'Rollers need a newer version of the duck’s software. Update it in Settings → Software, then try again.'
    : why;
}

/** When the roller (or the foot) clips in, in either clip: its "Clac!". */
const CLAC_AT = 5.39;

/**
 * **Rollers on, or off, shown as well as said**: a close-up of one ankle,
 * played once in a white circle — the latch pushed forward, the foot (or the
 * roller) tipped off backwards, the other hooked at the back and clipped at
 * the front, "Clac!". Tap it to see it again. The foot-to-roller clip is the
 * accessory pack page's; roller-to-foot was rendered the same way.
 */
function SwapHow({
  clip,
  poster,
  framing = 'scale(1.28) translate(5%, 11%)',
  title,
  done,
  warning,
  children,
  onDone,
  onCancel,
}: {
  clip: string;
  poster: string;
  /** Where the ankle sits in this clip's frame, moved to the circle's middle
   *  and enlarged: measured on the clip, start and end pose. */
  framing?: string;
  title: string;
  done: string;
  warning: string;
  children: React.ReactNode;
  onDone: () => void;
  onCancel: () => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [clac, setClac] = useState(false);
  const [ended, setEnded] = useState(false);
  function replay() {
    const v = video.current;
    if (!v) return;
    setEnded(false);
    setClac(false);
    v.currentTime = 0;
    void v.play().catch(() => {});
  }
  return (
    <>
      <button className="swap-clip" onClick={replay} aria-label="Play it again">
        <video
          ref={video}
          src={clip}
          poster={poster}
          style={{ transform: framing }}
          autoPlay
          muted
          playsInline
          onTimeUpdate={(e) => setClac(Math.abs(e.currentTarget.currentTime - CLAC_AT) < 0.6)}
          onEnded={() => setEnded(true)}
        />
        {clac && <span className="swap-clac">Clac!</span>}
        {ended && <span className="swap-again">↻ Again</span>}
      </button>
      <div className="swap-side">
        <h2>{title}</h2>
        <p>{children}</p>
        <p className="swap-warn" role="note">
          ⚠ {warning}
        </p>
        <div className="land-ask-row">
          <button className="primary" onClick={onDone}>
            {done}
          </button>
          <button className="quiet" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </>
  );
}
