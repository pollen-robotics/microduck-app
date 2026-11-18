/**
 * The screen a duck opens on: things to make it do.
 *
 * **Play first, machinery behind ⚙.** The page this replaces was the robot's
 * health — a verdict and nine readings — with Drive as its one action, which
 * is the right page for whoever is fixing a duck and the wrong one for whoever
 * is playing with it. The readings are still one tap away (the verdict line,
 * and ⚙ → Duck health); what is here is what somebody holding a duck wants to
 * press.
 *
 * **What each row needs from the robot**, because it decides what a row can
 * promise:
 *
 * - *Say*: `robot.sound`, over Bluetooth, asleep or awake. Nothing to wait for.
 * - *Wake up / Sit down*: the sit latch or the enable, over Bluetooth.
 * - *Drive* opens the camera screen: steering wants the picture.
 * - *The games, sing and light* are switches, thrown over Bluetooth
 *   (`robot_play`) — no screen to open, no video. **One game at a time**
 *   (`games.ts`): a tap switches off the one that was on, like a mode tag. The
 *   lit tile is what `robot.mode` says, polled with the rest, so a game a tag
 *   or the pad started shows too.
 * - *An older robot*, whose `btd` refuses them (`PERMISSION_DENIED`), gets the
 *   same switches over a video session nobody sees (`quietlink.ts`), which
 *   needs wifi. Its `robot.mode` is refused too, so the lit tile is then what
 *   this phone last switched.
 *
 * - *Take a photo*: `photo.take` (v68), over Bluetooth. Shown only to a robot
 *   whose greeting says it has it — there is no asking an older one without
 *   it taking the picture, so the version is the test.
 *
 * **No moves here, for now.** Skills (`robot.do`) are not safe enough yet to
 * sit one tap from the home screen; `Play.tsx` keeps the grid, unreachable.
 */

import { useEffect, useState } from 'react';
import {
  netStatus,
  osStatus,
  robotHealth,
  robotPolicies,
  robotSound,
  photoTake,
  PHOTO_TAKE_SINCE,
  robotGreeting,
  robotMode,
  robotPlay,
  onLinkState,
  robotDo,
  startDriving,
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
import { showSing } from '../robot/prefs';
import { overVideo } from '../robot/quietlink';
import { settle } from '../robot/settle';
import type { PhotoWatch } from '../robot/photos';
import DuckMark from './DuckMark';
import ErrorNote from './ErrorNote';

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

export default function Home({
  address,
  name,
  photos,
  onDrive,
  onHealth,
  onSettings,
  onSoftware,
  onJoinWifi,
  onPhotos,
  onCards,
}: {
  address: string;
  name: string;
  photos: PhotoWatch;
  /** Open the camera screen. */
  onDrive: () => void;
  onHealth: () => void;
  onSettings: () => void;
  onSoftware: () => void;
  onJoinWifi: () => void;
  onPhotos: () => void;
  /** NFC cards: read, write, and set up the accessory pack's. */
  onCards: () => void;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [net, setNet] = useState<NetStatus | null>(null);
  const [os, setOs] = useState<OsStatus | null>(null);
  /** The calls in flight, by name: each button waits on its own. */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Which sound is playing, so the duck's beak opens on it. */
  const [quacking, setQuacking] = useState(false);
  /** `robot.mode`, polled; `null` until read, or from a `btd` that will not say. */
  const [now, setNow] = useState<ModeNow | null>(null);
  /** What this phone last switched: the lit tile when the robot cannot say. */
  /** The robot's API version, from its greeting: what it can be asked. */
  const [api, setApi] = useState<number | null>(null);
  const [belief, setBelief] = useState<{ game: Game | null; lit: boolean }>({ game: null, lit: false });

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

  function sitDown() {
    void run('sitting', async () => {
      const reply = await robotDo('sit_toggle');
      if (!reply.accepted) setSaid(reply.reason ?? 'It would not sit.');
      await settle(robotPolicies, (p) => {
        setPolicies(p);
        return p.sitting === true;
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

  /** The tile's game on, alone — or off, if it was the one on. */
  function playGame(game: Game) {
    const want = current === game ? null : game;
    void run(game, async () => {
      // Without `robot.mode`, this phone cannot know what else is on.
      const list = now || !want ? switches(current, want) : switchesBlind(want);
      const replies = await send(list);
      const refused = replies.find((r) => !r.accepted);
      if (refused) {
        setSaid(refused.reason ?? 'The duck said no.');
        return;
      }
      setBelief((b) => ({ ...b, game: want }));
      if (want === 'theremin') setSaid('Move a hand in front of its beak.');
      await readMode();
    });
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

  const awake = awakeOf(policies);
  /** The robot's word when it gives one, this phone's memory when not. */
  const current: Game | null = now ? gameOf(now) : belief.game;
  const lit = now ? !!now.flashlight : belief.lit;
  const onWifi = !!net?.ip4;
  const battery = health?.battery;
  const low = !!battery && battery.percent <= 20;
  const update = os?.available && os.available.build !== os.installed_build ? os.available : null;
  const updating = !!os && ['downloading', 'installing', 'rebooting'].includes(os.phase);

  const verdict: { tone: 'ok' | 'warn' | 'bad' | 'quiet'; word: string } = !health
    ? { tone: 'quiet', word: 'Saying hello…' }
    : !health.healthy && !health.degraded
      ? { tone: 'bad', word: 'Needs attention' }
      : awake === 'awake'
        ? { tone: 'ok', word: 'Ready to play' }
        : awake === 'sitting'
          ? { tone: 'quiet', word: 'Sitting' }
          : { tone: 'quiet', word: 'Resting' };

  const tiles: { game: Game; label: string; sub: string; accent: string }[] = [
    { game: 'laser', label: 'Laser chase', sub: 'it follows the dot', accent: 'pink' },
    { game: 'soccer_auto', label: 'Soccer', sub: 'finds the ball, kicks it', accent: 'cyan' },
    { game: 'autonomous', label: 'On its own', sub: 'lets it wander', accent: 'lilac' },
    { game: 'theremin', label: 'Sing', sub: 'a hand makes the note', accent: 'yellow' },
    // Hidden unless chosen in ⚙ (`prefs.ts`) — but never while it is on, so
    // it can always be stopped from here.
  ];
  const games = tiles.filter((t) => t.game !== 'theremin' || showSing() || current === 'theremin');
  // **Each button waits on its own call, not on everybody's.** One shared
  // `busy` greyed the whole Play grid for the length of a quack — a flicker
  // on every tap. The games wait on each other (one game at a time), getting
  // up and sitting wait on each other, and a sound waits on nothing: the
  // robot queues them.
  const gameBusy = GAMES.some((g) => busy.has(g));
  const posture = busy.has('waking') || busy.has('sitting');
  /** Known to need the video fallback, and no wifi to have it on. */
  const stuck = playsOverVideo.has(address) && !!net && !onWifi;

  return (
    <div className="home">
      <header className="home-head">
        <DuckMark big quacking={quacking} />
        <div className="home-title">
          <h1>{name}</h1>
          <button className={`home-verdict ${verdict.tone}`} onClick={onHealth}>
            <span className={`dot ${health ? 'live' : 'stale'}`} />
            {verdict.word}
            <span className="chev" aria-hidden>
              ›
            </span>
          </button>
        </div>
        <button className="home-gear" aria-label="Settings" onClick={onSettings}>
          ⚙
        </button>
      </header>

      {(update || updating) && (
        <button className="banner update" onClick={onSoftware}>
          <span className="row-main">
            {updating ? 'Updating…' : `Update available: ${update!.version}`}
          </span>
          <span className="chev" aria-hidden>
            ›
          </span>
        </button>
      )}
      {low && (
        <p className="home-low">
          Battery at {Math.round(battery!.percent)}% — time to charge it.
        </p>
      )}

      {awake === 'asleep' || awake === 'sitting' ? (
        <button className="primary home-wake" disabled={posture} onClick={wakeUp}>
          {busy.has('waking') ? 'Getting up…' : awake === 'sitting' ? 'Stand up' : 'Wake up'}
        </button>
      ) : awake === 'awake' ? (
        <button className="secondary home-wake" disabled={posture} onClick={sitDown}>
          {busy.has('sitting') ? 'Sitting down…' : 'Sit down'}
        </button>
      ) : null}

      <h2>Say</h2>
      <div className="say-row">
        {SOUNDS.map((s) => (
          <button
            key={s.tag}
            className="say"
            onClick={() => say(s.tag)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <h2>Play</h2>
      {net && !onWifi && (
        <div className="home-nowifi">
          <p className="sub">
            {stuck
              ? 'This duck plays over wifi until it is updated.'
              : 'Driving uses the camera, over wifi.'}
          </p>
          <button className="secondary" onClick={onJoinWifi}>
            Connect it to wifi
          </button>
        </div>
      )}
      <div className="play-grid">
        <button className="play orange" disabled={!onWifi} onClick={onDrive}>
          <span className="play-what">Drive</span>
          <span className="play-sub">camera and a stick</span>
        </button>
        {games.map((t) => {
          const on = current === t.game;
          return (
            <button
              key={t.game}
              className={`play ${t.accent}${on ? ' on' : ''}`}
              aria-pressed={on}
              disabled={gameBusy || stuck}
              onClick={() => playGame(t.game)}
            >
              <span className="play-what">{t.label}</span>
              <span className="play-sub">
                {busy.has(t.game) ? (on ? 'stopping…' : 'starting…') : on ? 'on · tap to stop' : t.sub}
              </span>
            </button>
          );
        })}
        <button
          className={`play cyan${lit ? ' on' : ''}`}
          aria-pressed={lit}
          disabled={busy.has('flashlight') || stuck}
          onClick={flipLight}
        >
          <span className="play-what">Light</span>
          <span className="play-sub">{lit ? 'on · tap to turn off' : 'on and off'}</span>
        </button>
      </div>

      {said && <p className="sub center home-said">{said}</p>}
      {error && <ErrorNote text={error} />}

      {api !== null && api >= PHOTO_TAKE_SINCE && (
        <button className="secondary home-snap" disabled={busy.has('photo')} onClick={takePhoto}>
          {busy.has('photo') ? 'Posing…' : 'Take a photo'}
        </button>
      )}
      <button className="home-photos" onClick={onPhotos}>
        <span className="row-main">Photos</span>
        <span className="row-sub">
          {photos.tooOld
            ? 'update the duck to see them'
            : photos.unseen > 0
              ? `${photos.unseen} new`
              : photos.photos?.length === 0
                ? 'touch the e-ink tag to its head'
                : photos.photos
                  ? `${photos.photos.length} on the duck`
                  : ''}
        </span>
        <span className="chev" aria-hidden>
          ›
        </span>
      </button>
      <button className="home-photos home-cards" onClick={onCards}>
        <span className="row-main">NFC cards</span>
        <span className="row-sub">read, write, set up the accessory cards</span>
        <span className="chev" aria-hidden>
          ›
        </span>
      </button>
    </div>
  );
}
