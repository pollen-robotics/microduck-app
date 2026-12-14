/**
 * The screen a duck opens on, asleep or awake — **one screen, not two**.
 *
 * Asleep, it is the duck's head, its sounds and one big *Wake up*. Awake, the
 * same page grows the duck's eye: the live video with a stick over it, the
 * two modes (walk, and the duck on its own), the sounds and the light behind
 * small buttons, *Stop/Start* (its policy) and *Go to sleep*. The head stays at the top either way, so
 * waking the duck changes what is under it rather than where you are.
 *
 * **What each control needs from the robot**:
 *
 * - *Say*: `robot.sound`, over Bluetooth, asleep or awake.
 * - *Wake up*: the sit latch if it is seated, else the enable (`Drive.tsx` has
 *   why that and not `robot.init`). *Go to sleep*: the duck on its own off,
 *   then `robot.rest` — it sits, eases into its rest pose and goes limp.
 * - *Walk / Autonomous*: one game at a time (`games.ts`), switched over
 *   Bluetooth (`robot_play`) — or a hidden video session on an older `btd`
 *   (`quietlink.ts`). Walk is no game on.
 * - *The eye*: WebRTC to `mediad` (`Live.tsx`), which needs wifi. **Only
 *   the camera** — no stick: nothing on this page steers the duck. Steering
 *   is *Drive my duck*, its own page in landscape (`Drive.tsx`).
 * - *Take a photo*: `photo.take` (v68), only on a robot whose greeting says so.
 *
 * Laser chase, soccer and sing are still in `games.ts` and on the robot, but
 * not offered here for now; a game a tag started lights neither tab, and Walk
 * switches it off.
 */

import { useEffect, useRef, useState } from 'react';
import {
  netStatus,
  osStatus,
  robotHealth,
  robotPolicies,
  robotSetMode,
  robotSound,
  photoTake,
  PHOTO_TAKE_SINCE,
  robotGreeting,
  robotMode,
  robotPlay,
  onLinkState,
  robotDo,
  robotRest,
  startDriving,
  stopDriving,
  type Health,
  type NetStatus,
  type ModeNow,
  type OsStatus,
  type OverBle,
  type PlayMode,
  type Policies,
  type SoundTag,
} from '../robot/api';
import { GAMES, gameOf, switches, switchesBlind, type Game } from '../robot/games';
import { overVideo } from '../robot/quietlink';
import { settle } from '../robot/settle';
import type { PhotoWatch } from '../robot/photos';
import DuckMark from './DuckMark';
import { flapBeak } from '../robot/beak';
import { useVideo } from '../robot/video';
import ModeTabs, { accentOf, homeModes, type ModeTab } from './ModeTabs';
import { RollersAsk, modeRefusal } from './Rollers';
import Live from './Live';
import ErrorNote from './ErrorNote';

/** Where each sound's bubble sits around the speech button, from its centre:
 * a half circle on the button's right, from above it round to below it,
 * symmetric about its middle — the button is at the screen's left edge, so the
 * fan opens away from it. A true circle, 36° apart, wide enough that the
 * bubbles clear the button and each other (a bubble is about 70 × 40).
 *
 * **Every tail is on the bubble's left**, the side facing the button, in the
 * middle of that edge, and each bubble is turned part of the way round so its
 * tail leans towards the button while the words stay readable. (Turning the
 * tail on its own, to aim it exactly, detached it from the bubble.) */
const BURST_ACCENTS = ['var(--pink)', 'var(--cyan)', 'var(--orange)', 'var(--lilac)', 'var(--yellow)'];
/** How much of the full turn towards the button a bubble takes: all of it
 *  would stand the top and bottom ones on end. */
const TURN = 0.55;
const BURST = [72, 36, 0, -36, -72].map((deg, i) => {
  const r = (deg * Math.PI) / 180;
  return {
    x: Math.round(Math.cos(r) * 112),
    y: Math.round(-Math.sin(r) * 112),
    accent: BURST_ACCENTS[i],
    tail: 'left',
    // Clockwise, in degrees, from a tail pointing straight left.
    tilt: Math.round(-deg * TURN),
  };
});

/** What the update card says, by `os.phase`. */
const UPDATE_WORDS: Record<string, string> = {
  checking: 'Checking…',
  downloading: 'Downloading…',
  installing: 'Installing…',
  rebooting: 'Restarting…',
};

/** How often to read whether it is up, and how it is. */
const POLL_MS = 3000;

const SOUNDS: { tag: SoundTag; label: string }[] = [
  { tag: 'chirp', label: 'Quack!' },
  { tag: 'greet', label: 'Hello' },
  { tag: 'inquire', label: 'Huh?' },
  { tag: 'coo', label: 'Coo' },
  { tag: 'alarm', label: 'Honk' },
];

/** Ducks whose `btd` refused the games over Bluetooth, by address, for as
 *  long as the app runs: straight to the video fallback from then on. Asked
 *  again after a restart, so a duck updated in between is found out. */
const playsOverVideo = new Set<string>();

/** Is it up and driving, as far as `robot.policies` says? */
type Awake = 'unknown' | 'asleep' | 'sitting' | 'awake';

function awakeOf(p: Policies | null): Awake {
  if (!p) return 'unknown';
  if (p.sitting === true) return 'sitting';
  if (!p.enabled || p.homed === false) return 'asleep';
  return 'awake';
}

/** The build whose update notice was put off with Later: hidden until the
 *  app is next opened, and on every visit to home until then. */
let laterBuild: string | null = null;

export default function Home({
  address,
  name,
  photos,
  onHealth,
  onProfile,
  onDrive,
  onSoftware,
  onJoinWifi,
  onCards,
  pack,
}: {
  address: string;
  name: string;
  photos: PhotoWatch;
  onHealth: () => void;
  /** The duck's profile: its head is the button. */
  onProfile: () => void;
  /** The landscape driving page (`Drive.tsx`). */
  onDrive: () => void;
  onSoftware: () => void;
  onJoinWifi: () => void;
  /** NFC cards (`Cards.tsx`). */
  onCards: () => void;
  /** It came with the accessory pack: soccer and laser are offered too. */
  pack: boolean;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [later, setLaterState] = useState<string | null>(laterBuild);
  const setLater = (build: string) => {
    laterBuild = build;
    setLaterState(build);
  };
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [net, setNet] = useState<NetStatus | null>(null);
  const [os, setOs] = useState<OsStatus | null>(null);
  /** The calls in flight, by name: each button waits on its own. */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Which sound is playing, so the duck's beak opens on it. */
  const [quacking, setQuacking] = useState(false);
  /** The sounds, while awake: behind the speech button, out of the eye's way. */
  const [talking, setTalking] = useState(false);
  /** `robot.mode`, polled; `null` until read, or from a `btd` that will not say. */
  const [now, setNow] = useState<ModeNow | null>(null);
  /** What this phone last switched: the lit tile when the robot cannot say. */
  /** The robot's API version, from its greeting: what it can be asked. */
  const [api, setApi] = useState<number | null>(null);
  const [belief, setBelief] = useState<{ game: Game | null; lit: boolean }>({ game: null, lit: false });
  /** The rollers popup: putting them on, or taking them off (then this game). */
  const [wheels, setWheels] = useState<'on' | { off: Game | null } | null>(null);
  /** What this phone just switched, until `robot.policies` says so too. */
  const [rollingHere, setRollingHere] = useState<boolean | null>(null);

  async function readAll() {
    // One after another: one characteristic, one write lock.
    try {
      setHealth(await robotHealth());
      setPolicies(await robotPolicies());
      setNet(await netStatus());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
    try {
      setOs(await osStatus());
    } catch {
      setOs(null);
    }
    try {
      setApi((await robotGreeting())?.api_version ?? null);
    } catch {
      setApi(null);
    }
    await readMode();
  }

  async function readMode() {
    try {
      setNow(await robotMode());
    } catch {
      setNow(null);
    }
  }

  useEffect(() => {
    void readAll();
    const stop = onLinkState((state) => {
      if (state === 'up') void readAll();
    });
    return () => {
      void stop.then((un) => un());
    };
  }, []);

  useEffect(() => {
    let gone = false;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const p = await robotPolicies();
          const h = await robotHealth();
          if (gone) return;
          setPolicies(p);
          setHealth(h);
          await readMode();
        } catch {
          // The next read will do; the link pill says when the radio is gone.
        }
      })();
    }, POLL_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, []);

  async function run(what: string, job: () => Promise<void>) {
    setBusy((was) => new Set(was).add(what));
    setError(null);
    setSaid(null);
    try {
      await job();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy((was) => {
        const now = new Set(was);
        now.delete(what);
        return now;
      });
    }
  }

  function say(tag: SoundTag) {
    void run(`say ${tag}`, async () => {
      setQuacking(true);
      // The beak with it, over the video when it is up (`robot/beak.ts`).
      void flapBeak(net?.ip4);
      try {
        await robotSound(tag);
      } finally {
        window.setTimeout(() => setQuacking(false), 600);
      }
    });
  }

  /** Up and driving, from wherever it is: the sit latch if it is seated, else
   *  the enable — which hands even a duck on its side to the standing policy
   *  (`Drive.tsx` has why that and not `robot.init`). */
  function wakeUp() {
    void run('waking', async () => {
      const now = await robotPolicies();
      const reply = now.sitting === true ? await robotDo('sit_toggle') : await startDriving();
      if (!reply.accepted) {
        setSaid(reply.reason ?? 'It would not get up.');
        return;
      }
      await settle(robotPolicies, (p) => {
        setPolicies(p);
        return awakeOf(p) === 'awake';
      });
    });
  }

  /** Throw these switches: over Bluetooth, or over a hidden video session
   *  when this duck's `btd` refuses them. */
  async function send(list: { mode: PlayMode; on: boolean }[]): Promise<OverBle[]> {
    if (!playsOverVideo.has(address)) {
      const replies: OverBle[] = [];
      for (const s of list) {
        const reply = await robotPlay(s.mode, s.on);
        if (!reply.over_ble) {
          playsOverVideo.add(address);
          return [...replies, ...(await overVideo(list.slice(replies.length)))];
        }
        replies.push(reply);
      }
      return replies;
    }
    return overVideo(list);
  }

  function takePhoto() {
    void run('photo', async () => {
      const reply = await photoTake();
      if (!reply.accepted) {
        setSaid(reply.reason ?? 'It would not take a photo.');
        return;
      }
      setSaid('Smile! It counts down with its light.');
      // The sequence is about seven seconds; the watch would find it anyway,
      // this only makes it show up as soon as it is kept.
      window.setTimeout(() => void photos.refresh(), 9000);
    });
  }

  function flipLight() {
    void run('flashlight', async () => {
      const [reply] = await send([{ mode: 'flashlight', on: true }]);
      if (!reply.accepted) setSaid(reply.reason ?? 'The duck said no.');
      else setBelief((b) => ({ ...b, lit: !b.lit }));
      await readMode();
    });
  }

  /** Make `want` the only game on, `null` for none: what the tabs switch. */
  function only(want: Game | null) {
    if (current === want) return;
    void run(want ?? 'walk', async () => {
      // Without `robot.mode`, this phone cannot know what else is on.
      const list = now || !want ? switches(current, want) : switchesBlind(want);
      const replies = await send(list);
      const refused = replies.find((r) => !r.accepted);
      if (refused) {
        setSaid(refused.reason ?? 'The duck said no.');
        return;
      }
      setBelief((b) => ({ ...b, game: want }));
      await readMode();
    });
  }

  /** On or off the rollers: the popup says how, the duck standing still while
   *  it is open (as on the drive page). `then`: the game to start once off. */
  function pickMode(t: ModeTab) {
    setSaid(null);
    if (t.key === 'roller') return askWheels(rolling ? { off: null } : 'on');
    if (rolling) return askWheels({ off: t.key === 'walk' ? null : (t.key as Game) });
    if (t.key === 'walk') return only(null);
    only(t.on ? null : (t.key as Game));
  }

  function askWheels(what: 'on' | { off: Game | null }) {
    setWheels(what);
    if (!stopped) void stopDriving().catch(() => {});
  }

  function cancelWheels() {
    setWheels(null);
    if (!stopped) void startDriving().catch(() => {});
  }

  /** Change the drive mode, the rollers put on (or taken off). */
  function shift(to: 'walk' | 'roller', then: Game | null = null) {
    setWheels(null);
    void run('roller', async () => {
      try {
        // No game on rollers: stopped first, so a refusal leaves it as it was.
        const reply = await robotSetMode(to);
        if (!reply.accepted) {
          setSaid(modeRefusal(reply.reason ?? 'It would not change mode.'));
          return;
        }
        if (to === 'roller' && current) {
          await send(switches(current, null));
          setBelief((b) => ({ ...b, game: null }));
        }
        setRollingHere(to === 'roller');
        await settle(
          robotPolicies,
          (p) => {
            setPolicies(p);
            return p.mode === to;
          },
          { tries: 20, gap: 500 },
        );
        if (then) {
          await send(now ? switches(current, then) : switchesBlind(then));
          setBelief((b) => ({ ...b, game: then }));
        }
      } catch (e) {
        setSaid(modeRefusal(String(e)));
      } finally {
        if (!stopped) await startDriving().catch(() => {});
        setRollingHere(null);
        await readMode();
      }
    });
  }

  /** Stop the policy, the duck standing where it is; or start it again. The
   *  pad's Start, as two plain calls rather than a toggle (`api.ts`). */
  function startStop() {
    const stop = !stopped;
    void run('startstop', async () => {
      const reply = stop ? await stopDriving() : await startDriving();
      if (!reply.accepted) return setSaid(reply.reason ?? (stop ? 'It would not stop.' : 'It would not start.'));
      setStoppedHere(stop);
    });
  }

  function goToSleep() {
    void run('sleeping', async () => {
      if (current) {
        const replies = await send(switches(current, null));
        if (replies.some((r) => !r.accepted)) setSaid('It would not stop what it was doing.');
        else setBelief((b) => ({ ...b, game: null }));
      }
      // Stopped (Stop), the policy is not there to sit it down and the rest
      // goes wrong: started again first, just for bedtime.
      if (stopped) {
        const started = await startDriving();
        if (started.accepted) {
          setStoppedHere(false);
          await new Promise((r) => setTimeout(r, 600));
        }
      }
      // Its bedtime, as the pad's held Select: it sits, eases into the rest
      // pose, then goes limp. A few seconds, so watch for it to be done.
      const reply = await robotRest();
      if (!reply.accepted) setSaid(reply.reason ?? 'It would not go to sleep.');
      // Done when the screen would say asleep: off its feet (`homed` false —
      // the servo reboot leaves it limp) and out of the seat. Not `enabled`,
      // which says a walking policy is loaded and stays true while it sleeps.
      await settle(
        robotPolicies,
        (p) => {
          setPolicies(p);
          return awakeOf(p) === 'asleep';
        },
        { tries: 15, gap: 700 },
      );
      await readMode();
    });
  }

  const awake = awakeOf(policies);
  /** On its rollers (`robot.policies`' mode): switched here, by a card or the pad. */
  const rolling = rollingHere ?? policies?.mode === 'roller';
  /** The robot's word when it gives one, this phone's memory when not. */
  const current: Game | null = now ? gameOf(now) : belief.game;
  const lit = now ? !!now.flashlight : belief.lit;
  const onWifi = !!net?.ip4;
  const battery = health?.battery;
  const low = !!battery && battery.percent <= 20;
  const update = os?.available && os.available.build !== os.installed_build ? os.available : null;
  const updating = !!os && ['downloading', 'installing', 'rebooting'].includes(os.phase);
  /** Installed already (by the fleet, from 1.5.0): only a restart away. */
  const staged = !!update && !!os?.other?.good && os.other.build === update.build;

  const verdict: { tone: 'ok' | 'warn' | 'bad' | 'quiet'; word: string } = !health
    ? { tone: 'quiet', word: 'Saying hello…' }
    : !health.healthy
      ? health.degraded
        ? { tone: 'warn', word: 'Degraded' }
        : { tone: 'bad', word: 'Needs attention' }
      : awake === 'awake'
        ? { tone: 'ok', word: 'Awake' }
        : awake === 'sitting'
          ? { tone: 'quiet', word: 'Sitting' }
          : { tone: 'quiet', word: 'Resting' };

  const gameBusy = GAMES.some((g) => busy.has(g)) || busy.has('walk');
  const posture = busy.has('waking') || busy.has('sleeping');
  /** Known to need the video fallback, and no wifi to have it on. */
  const stuck = playsOverVideo.has(address) && !!net && !onWifi;
  const up = awake === 'awake';
  // **Is its policy driving, or stopped where it stands?** `robot.state`
  // says (`held` is stopped), and only over the video — Bluetooth has no
  // answer to it — so without the eye up, it is what this phone last asked.
  const { state: eye } = useVideo(up && onWifi ? net!.ip4! : null);
  const [stoppedHere, setStoppedHere] = useState(false);
  const stopped = eye ? eye.policy === 'held' : stoppedHere;
  // **Waking opens the eye.** Only a duck seen asleep and then awake blinks
  // its camera open: one already up when the page opens just shows it.
  const was = useRef(awake);
  const [woke, setWoke] = useState(false);
  useEffect(() => {
    if ((was.current === 'asleep' || was.current === 'sitting') && awake === 'awake') setWoke(true);
    was.current = awake;
  }, [awake]);
  const tabs: ModeTab[] = homeModes(pack).map((g) => ({
    key: g,
    on: g === 'roller' ? rolling : g === 'walk' ? !current && !rolling : !rolling && current === g,
    // Starting it, or stopping it (which runs as `walk`).
    wait:
      g === 'roller'
        ? busy.has('roller')
        : busy.has(g) || (current === g && busy.has('walk')),
  }));
  const accent = accentOf(tabs);
  const canSnap = api !== null && api >= PHOTO_TAKE_SINCE;

  const sounds = (
    <div className="say-row">
      {SOUNDS.map((s) => (
        <button key={s.tag} className="say" onClick={() => say(s.tag)}>
          {s.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="home">
      <header className="home-head">
        {/* **The head is the way to the duck's profile**, where the gear used
            to be: drawn as a button — a frame, a hard shadow and its label
            under the head — and it presses in like the other buttons. */}
        <button className="home-avatar" aria-label={`${name}'s profile`} onClick={onProfile}>
          <DuckMark big quacking={quacking} />
          <span className="avatar-tag" aria-hidden>
            Profile ›
          </span>
        </button>
        <div className="home-title">
          <h1>{name}</h1>
          <button className={`home-verdict ${verdict.tone}`} onClick={onHealth}>
            {battery && (
              <>
                <BatteryIcon percent={battery.percent} />
                <span className="home-percent">{Math.round(battery.percent)}%</span>
              </>
            )}
            {verdict.word}
            <span className="chev" aria-hidden>
              ›
            </span>
          </button>
        </div>
      </header>

      {/* **A duck that is not well says so before anything else**: a notice
          under the head — a bar on its side, a wash of its colour, a dot on
          its icon — yellow when degraded, red when it needs attention, and a
          button to the health page. Degraded is the board, not the release —
          the words say so, so nobody reaches for an update or a rollback. */}
      {health && !health.healthy && (
        <Notice
          tone={health.degraded ? 'warn' : 'bad'}
          icon="alert"
          title={health.degraded ? 'Running degraded' : 'Needs attention'}
          go="See why"
          onGo={onHealth}
        >
          {sentence(health.reason ?? (health.degraded ? 'something on the board is off' : 'something is wrong'))}
          {health.degraded && ' The board, not the software.'}
        </Notice>
      )}

      {/* **A new version is the other thing that interrupts the page**: the
          same notice in pink, its button to the software page that installs
          it. Later hides it until the app is next opened. While it installs,
          it says how far instead. */}
      {updating ? (
        <Notice tone="new" icon="download" title={UPDATE_WORDS[os!.phase] ?? 'Updating…'}>
          {os!.phase === 'downloading'
            ? `${Math.round(os!.progress)}% · keep it on and nearby.`
            : 'Keep it on and nearby.'}
          {os!.phase === 'downloading' && (
            <span className="update-bar" aria-hidden>
              <span style={{ width: `${Math.max(2, Math.min(100, os!.progress))}%` }} />
            </span>
          )}
        </Notice>
      ) : (
        update &&
        later !== update.build && (
          <Notice
            tone="new"
            icon="download"
            title={staged ? 'Ready to restart' : 'Update ready'}
            go={staged ? 'Restart' : 'Update now'}
            onGo={onSoftware}
            onLater={() => setLater(update.build)}
          >
            {staged
              ? `Version ${update.version} is downloaded. It starts at ${name}'s next restart.`
              : `Version ${update.version} for ${name}. Install it to keep it running at its best.`}
          </Notice>
        )
      )}
      {low && (
        <p className="home-low">
          Battery at {Math.round(battery!.percent)}% — time to charge it.
        </p>
      )}

      {!up ? (
        <>
          {sounds}
          <div className={`stage asleep${busy.has('waking') ? ' waking' : ''}`}>
            <span className="zzz" aria-hidden>
              Zzz
            </span>
            {/* Getting up takes a few seconds: the button wobbles the whole
                time, like a duck shaking itself awake, so it reads as
                happening rather than stuck. */}
            <button
              className={`wake${busy.has('waking') ? ' waking' : ''}`}
              disabled={posture || awake === 'unknown'}
              onClick={wakeUp}
            >
              {busy.has('waking')
                ? 'Getting up…'
                : busy.has('sleeping')
                  ? 'Going to sleep…'
                  : awake === 'unknown'
                    ? '…'
                    : 'Wake up'}
            </button>
          </div>
          <p className="home-hint">
            Wake it up to <strong>see through its eye</strong> and drive. Walking and
            wandering on its own start from there.
          </p>
        </>
      ) : (
        <>
          <ModeTabs
            tabs={tabs}
            disabled={gameBusy || stuck || busy.has('roller')}
            onPick={pickMode}
            scroll={pack}
          />

          {onWifi ? (
            <>
              <Live ip={net!.ip4!} accent={accent} opening={woke} />
              <button className="drive-my-duck" onClick={onDrive}>
                Drive my duck
                <span aria-hidden>›</span>
              </button>
            </>
          ) : (
            <div className="stage nowifi">
              <p>
                {stuck
                  ? 'This duck plays over wifi until it is updated.'
                  : 'Its eye is sent over wifi.'}
              </p>
              <button className="secondary" onClick={onJoinWifi}>
                Connect it to wifi
              </button>
            </div>
          )}

          <div className="tools">
            {/* The sounds burst out of the speech button in a fan of bubbles;
                one tap on a bubble says it and folds them back, as does a
                second tap on the button. */}
            <div className="tool-wrap">
              <button
                className={`tool${talking ? ' on' : ''}`}
                aria-label="Sounds"
                aria-expanded={talking}
                onClick={() => setTalking((t) => !t)}
              >
                <ChatIcon />
              </button>
              {talking && <div className="burst-veil" onClick={() => setTalking(false)} />}
              {talking && (
                <div className="say-burst">
                  {SOUNDS.map((s, i) => {
                    const at = BURST[i % BURST.length];
                    return (
                      <span
                        key={s.tag}
                        className="burst-spot"
                        style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
                      >
                        <button
                          className={`say tail-${at.tail}`}
                          style={
                            {
                              animationDelay: `${i * 35}ms`,
                              '--accent': at.accent,
                              rotate: `${at.tilt}deg`,
                            } as React.CSSProperties
                          }
                          onClick={() => {
                            say(s.tag);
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
            <button
              className="tool"
              aria-label="Take a photo"
              disabled={!canSnap || busy.has('photo')}
              onClick={takePhoto}
            >
              <CameraIcon />
            </button>
            <button
              className={`tool${lit ? ' on' : ''}`}
              aria-label="Light"
              aria-pressed={lit}
              disabled={busy.has('flashlight') || stuck}
              onClick={flipLight}
            >
              <TorchIcon />
            </button>
          </div>

          {/* Its policy, stopped and started where it stands; and its bed. */}
          <div className="sleep-row">
            <button
              className={`sleep startstop${stopped ? ' stopped' : ''}`}
              aria-pressed={stopped}
              disabled={posture || busy.has('startstop')}
              onClick={startStop}
            >
              <span className={stopped ? 'start-mark' : 'stop-mark'} aria-hidden />
              {busy.has('startstop') ? '…' : stopped ? 'Start' : 'Stop'}
            </button>
            <button className="sleep" disabled={posture} onClick={goToSleep}>
              <span className="zzz small" aria-hidden>
                Zzz
              </span>
              {busy.has('sleeping') ? 'Going to sleep…' : 'Go to sleep'}
            </button>
          </div>
        </>
      )}

      {said && <p className="sub center home-said">{said}</p>}
      {error && <ErrorNote text={error} />}

      <div className="home-foot">
        <button className="foot-tile" onClick={onCards}>
          <span className="foot-what">NFC tools</span>
          <span className="foot-sub">read, write, set up</span>
        </button>
      </div>

      {wheels && (
        <RollersAsk
          on={wheels === 'on'}
          upright
          onDone={() => shift(wheels === 'on' ? 'roller' : 'walk', wheels === 'on' ? null : wheels.off)}
          onCancel={cancelWheels}
        />
      )}
    </div>
  );
}

/** A notice under the head: a bar on its side, a wash of its colour, an icon
 *  with a dot, a big title, what it is about, and its button. */
function Notice({
  tone,
  icon,
  title,
  go,
  onGo,
  onLater,
  children,
}: {
  /** Pink for a new version, yellow for degraded, red for needs attention. */
  tone: 'new' | 'warn' | 'bad';
  icon: 'download' | 'alert';
  title: string;
  go?: string;
  onGo?: () => void;
  onLater?: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className={`notice ${tone}`} role="status">
      <span className="notice-icon" aria-hidden>
        <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="2.4">
          {icon === 'download' ? (
            <path d="M11 3v11M6 9.5l5 5 5-5M4 19h14" />
          ) : (
            <path d="M11 2.5 20.5 19h-19ZM11 8.5v5M11 15.5v1.5" />
          )}
        </svg>
      </span>
      <div className="notice-body">
        <h2 className="notice-title">{title}</h2>
        <p className="notice-text">{children}</p>
        {(go || onLater) && (
          <div className="notice-actions">
            {go && (
              <button className="notice-go" onClick={onGo}>
                {go}
              </button>
            )}
            {onLater && (
              <button className="notice-later" onClick={onLater}>
                Later
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** A reason as the duck words it (`servo power is off`), as a sentence. */
const sentence = (s: string) =>
  s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.');

function BatteryIcon({ percent }: { percent: number }) {
  const fill = Math.max(0, Math.min(100, percent)) / 100;
  return (
    <svg className="battery" width="38" height="18" viewBox="0 0 38 18" aria-hidden>
      <rect x="1.5" y="1.5" width="31" height="15" fill="none" stroke="currentColor" strokeWidth="3" />
      <rect x="34" y="6" width="3" height="6" fill="currentColor" />
      <rect x="5" y="5" width={24 * fill} height="8" fill="currentColor" />
    </svg>
  );
}

const ICON = {
  width: 28,
  height: 28,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinejoin: 'round' as const,
  strokeLinecap: 'round' as const,
  'aria-hidden': true,
};

function ChatIcon() {
  return (
    <svg {...ICON}>
      <path d="M3 4h18v12H10l-5 4v-4H3z" />
    </svg>
  );
}

function CameraIcon() {
  return (
    <svg {...ICON}>
      <path d="M3 7h4l2-3h6l2 3h4v13H3z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  );
}

function TorchIcon() {
  return (
    <svg {...ICON}>
      <path d="M7 3h10v4l-3 4v10h-4V11L7 7z" />
      <line x1="7" y1="7" x2="17" y2="7" />
      <line x1="12" y1="13" x2="12" y2="15" />
    </svg>
  );
}
