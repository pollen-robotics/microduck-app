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
 * - *Moves*: `robot.do`, over Bluetooth, but only once something is driving.
 *   **Said, not enforced** — the reasoning is `Play.tsx`'s: `homed` is false
 *   from boot until somebody stands the duck up, so gating the tiles on it
 *   gave a grid of dead tiles on exactly the duck that most needed pressing.
 *   Wake up sits directly above them, and a refusal is shown as the robot's
 *   own sentence.
 * - *Play*: laser chase, soccer, on its own and driving walk the robot, which
 *   `btd` will not do over the radio, so each opens the camera screen, which
 *   switches it on over the video connection. Sing and light are asked over
 *   Bluetooth first; a robot whose `btd` predates routing them says so with
 *   `PERMISSION_DENIED`, and from then on this duck's sing and light open the
 *   camera screen too.
 */

import { useEffect, useState } from 'react';
import {
  netStatus,
  osStatus,
  robotFlashlight,
  robotHealth,
  robotPolicies,
  robotSkills,
  robotSound,
  robotTheremin,
  onLinkState,
  robotDo,
  startDriving,
  type Health,
  type NetStatus,
  type OsStatus,
  type PlayMode,
  type Policies,
  type Skills,
  type SoundTag,
} from '../robot/api';
import { useMoves } from '../robot/moves';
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

/** The sit↔stand latch is Wake up / Sit down here, not a move. */
const NOT_A_MOVE = new Set(['sit_toggle']);

/** Names the release ships, in words. Anything else is its own name, tidied. */
const MOVE_WORDS: Record<string, string> = {
  roulade: 'Roll',
  kick_left: 'Kick left',
  kick_right: 'Kick right',
};

export function moveLabel(name: string): string {
  const known = MOVE_WORDS[name];
  if (known) return known;
  const words = name.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Ducks whose `btd` refused sing and light over Bluetooth, by address, for
 *  as long as the app runs. Asked again after a restart: a duck updated in
 *  between answers over Bluetooth from then on. */
const videoOnly = new Set<string>();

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
  onPlay,
  onHealth,
  onSettings,
  onSoftware,
  onJoinWifi,
  onPhotos,
}: {
  address: string;
  name: string;
  photos: PhotoWatch;
  /** Open the camera screen, switching `start` on once it is connected. */
  onPlay: (start: PlayMode | null) => void;
  onHealth: () => void;
  onSettings: () => void;
  onSoftware: () => void;
  onJoinWifi: () => void;
  onPhotos: () => void;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [policies, setPolicies] = useState<Policies | null>(null);
  const [skills, setSkills] = useState<Skills | null>(null);
  const [net, setNet] = useState<NetStatus | null>(null);
  const [os, setOs] = useState<OsStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Which sound is playing, so the duck's beak opens on it. */
  const [quacking, setQuacking] = useState(false);
  /** Sing has no toggle on the wire, so this is what this phone last set. */
  const [singing, setSinging] = useState(false);
  const [needsVideo, setNeedsVideo] = useState(videoOnly.has(address));
  const moves = useMoves();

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
      setSkills(await robotSkills());
    } catch {
      setSkills(null);
    }
    try {
      setOs(await osStatus());
    } catch {
      setOs(null);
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
    setBusy(what);
    setError(null);
    setSaid(null);
    try {
      await job();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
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

  function move(name: string, seconds: number | null | undefined) {
    if (moves.running === name) {
      void run('stopping', async () => {
        const reply = await moves.stop();
        if (!reply.accepted && reply.reason) setSaid(reply.reason);
      });
      return;
    }
    void run(name, async () => {
      const reply = await moves.ask(name, seconds);
      if (!reply.accepted) setSaid(reply.reason ?? `${moveLabel(name)} was refused.`);
    });
  }

  /** Sing or light over Bluetooth, or on the camera screen when this duck's
   *  `btd` does not route them. */
  function bleOrVideo(mode: 'theremin' | 'flashlight') {
    if (needsVideo) {
      onPlay(mode);
      return;
    }
    void run(mode, async () => {
      const reply =
        mode === 'theremin' ? await robotTheremin(!singing) : await robotFlashlight();
      if (!reply.over_ble) {
        videoOnly.add(address);
        setNeedsVideo(true);
        if (onWifi) onPlay(mode);
        else setSaid('This duck sings and lights up over wifi. Connect it to a network first.');
        return;
      }
      if (!reply.accepted) setSaid(reply.reason ?? 'The duck said no.');
      else if (mode === 'theremin') {
        setSinging(!singing);
        setSaid(singing ? null : 'Move a hand in front of its beak.');
      }
    });
  }

  const awake = awakeOf(policies);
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

  const list = skills
    ? [
        ...skills.skills.map((k) => ({ name: k.name, seconds: k.duration })),
        ...skills.built_in.map((n) => ({ name: n, seconds: null })),
      ].filter((k) => !NOT_A_MOVE.has(k.name))
    : [];

  const playTiles: { mode: PlayMode | null; label: string; sub: string; accent: string }[] = [
    { mode: null, label: 'Drive', sub: 'camera and a stick', accent: 'orange' },
    { mode: 'laser', label: 'Laser chase', sub: 'it follows the dot', accent: 'pink' },
    { mode: 'soccer_auto', label: 'Soccer', sub: 'finds the ball, kicks it', accent: 'cyan' },
    { mode: 'autonomous', label: 'On its own', sub: 'lets it wander', accent: 'lilac' },
  ];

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
        <button className="primary home-wake" disabled={!!busy} onClick={wakeUp}>
          {busy === 'waking' ? 'Getting up…' : awake === 'sitting' ? 'Stand up' : 'Wake up'}
        </button>
      ) : null}

      <h2>Say</h2>
      <div className="say-row">
        {SOUNDS.map((s) => (
          <button
            key={s.tag}
            className="say"
            disabled={busy === `say ${s.tag}`}
            onClick={() => say(s.tag)}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="home-section">
        <h2>Moves</h2>
        {awake === 'awake' && (
          <button className="quiet" disabled={!!busy || moves.running !== null} onClick={sitDown}>
            {busy === 'sitting' ? 'sitting…' : 'Sit down'}
          </button>
        )}
      </div>
      {awake !== 'awake' && awake !== 'unknown' && (
        <p className="sub">Wake it up first — it moves once it is on its feet.</p>
      )}
      <div className="moves-grid">
        {list.map((k) => {
          const going = moves.running === k.name;
          return (
            <button
              key={k.name}
              className={`move${going ? ' going' : ''}`}
              disabled={going ? false : moves.running !== null || busy === k.name}
              onClick={() => move(k.name, k.seconds)}
            >
              {going
                ? moves.stopping
                  ? 'Stopping…'
                  : `■ Stop${moves.left ? ` · ${Math.ceil(moves.left)}s` : ''}`
                : moveLabel(k.name)}
            </button>
          );
        })}
        {skills && list.length === 0 && <p className="sub">This duck has no moves yet.</p>}
      </div>

      <h2>Play</h2>
      {net && !onWifi && (
        <div className="home-nowifi">
          <p className="sub">Driving and games use the camera, over wifi.</p>
          <button className="secondary" onClick={onJoinWifi}>
            Connect it to wifi
          </button>
        </div>
      )}
      <div className="play-grid">
        {playTiles.map((t) => (
          <button
            key={t.label}
            className={`play ${t.accent}`}
            disabled={!onWifi}
            onClick={() => onPlay(t.mode)}
          >
            <span className="play-what">{t.label}</span>
            <span className="play-sub">{t.sub}</span>
          </button>
        ))}
        <button
          className={`play yellow${singing ? ' on' : ''}`}
          disabled={busy === 'theremin' || (needsVideo && !onWifi)}
          onClick={() => bleOrVideo('theremin')}
        >
          <span className="play-what">{singing ? 'Stop singing' : 'Sing'}</span>
          <span className="play-sub">a hand makes the note</span>
        </button>
        <button
          className="play cyan"
          disabled={busy === 'flashlight' || (needsVideo && !onWifi)}
          onClick={() => bleOrVideo('flashlight')}
        >
          <span className="play-what">Light</span>
          <span className="play-sub">on and off</span>
        </button>
      </div>

      {said && <p className="sub center home-said">{said}</p>}
      {error && <ErrorNote text={error} />}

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
    </div>
  );
}
