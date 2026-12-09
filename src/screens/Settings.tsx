/**
 * What the setup wizard asked, asked again: wifi, the name, the account.
 *
 * **The wizard's own steps, not copies of them.** Each of the three can be
 * skipped or answered "later" on the first day, and before this screen there
 * was no later: a duck set up without wifi showed a greyed-out Drive and the
 * only way to put it on a network was to forget it and set it up again. So
 * each row opens the very step the wizard showed (`WifiStep`, `NameStep`,
 * `Account`), in its `settings` mode — no way past it, since leaving is the
 * back button, and a finish that says Done rather than Continue.
 *
 * Each row carries its current answer, so the menu says what it is set to
 * before anybody taps. A read that fails leaves its row blank rather than
 * blocking the others; the step behind it reports the failure in its words.
 *
 * **The volume is the one row that is not a step**: a slider in the menu
 * itself, because a level is chosen by ear and the duck is right there. Each
 * move is sent as it happens — one call in flight, the newest level next — so
 * the duck gets louder under the thumb. A robot too old to have a volume
 * (before API v66) has no such row.
 *
 * Reached from the duck's profile (`Profile.tsx`), under its Settings button.
 *
 * **The machinery lives here too**: the duck's health (what used to be the
 * page a duck opened on), its software and its gamepad. The home screen is for
 * playing; this is where somebody fixing a duck looks.
 */

import { useContext, useEffect, useRef, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import Account from './Account';
import ErrorNote from './ErrorNote';
import { withDetail } from '../robot/say';
import { ColourStep, NameStep, WifiStep } from './Steps';
import { CurrentColour } from './DuckMark';
import { COLOUR_WORDS, type DuckKey } from '../robot/colours';
import { setShowSing, showSing } from '../robot/prefs';
import { PACK_URL, PATTERN_WORDS, duckHasPack, duckPattern, setDuckHasPack } from '../robot/looks';
import {
  accountStatus,
  netStatus,
  robotVolume,
  setTelemetry,
  setVolume,
  systemInfo,
  telemetryStatus,
  type Telemetry,
  type Volume,
} from '../robot/api';

export type SettingsPage = 'wifi' | 'name' | 'colour' | 'account';

/** The pages the menu opens that are not setup steps. */
export type MachineryPage = 'health' | 'software' | 'gamepad';

/** The menu. */
export function SettingsMenu({
  duck,
  onOpen,
  onGo,
}: {
  /** Which duck, for what this phone keeps about it (its pack). */
  duck: DuckKey;
  onOpen: (page: SettingsPage) => void;
  onGo: (page: MachineryPage) => void;
}) {
  const [network, setNetwork] = useState<string | null>(null);
  const [named, setNamed] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [volume, setVolumeRead] = useState<Volume | null>(null);
  const [telemetry, setTelemetryRead] = useState<Telemetry | null>(null);

  useEffect(() => {
    void (async () => {
      // One at a time, as everywhere else: one characteristic, one write lock.
      try {
        const net = await netStatus();
        setNetwork(net.ip4 ? `${net.ssid ?? 'connected'} · ${net.ip4}` : 'not connected');
      } catch {
        setNetwork(null);
      }
      try {
        setNamed((await systemInfo()).name);
      } catch {
        setNamed(null);
      }
      try {
        const now = await accountStatus();
        setOwner(now.account ? now.account.username : 'not signed in');
      } catch {
        setOwner(null);
      }
      try {
        setVolumeRead(await robotVolume());
      } catch {
        // An older robot: no volume to set, so no row.
        setVolumeRead(null);
      }
      try {
        setTelemetryRead(await telemetryStatus());
      } catch {
        // Before API v47, or a failed read: no switch until Settings is reopened.
        setTelemetryRead(null);
      }
    })();
  }, []);

  const colour = useContext(CurrentColour);
  const rows: { page: SettingsPage; what: string; value: string | null }[] = [
    { page: 'wifi', what: 'Wifi', value: network },
    { page: 'name', what: 'Name', value: named },
    {
      page: 'colour',
      what: 'Colour',
      value: colour
        ? COLOUR_WORDS[colour] +
          (duckPattern(duck) !== 'none' ? ` · ${PATTERN_WORDS[duckPattern(duck)]} stickers` : '')
        : 'not said',
    },
    { page: 'account', what: 'Hugging Face account', value: owner },
  ];

  return (
    <>
      <h1>Settings</h1>
      <ul className="rows menu">
        {rows.map((row) => (
          <li key={row.page}>
            <button className="row" onClick={() => onOpen(row.page)}>
              <span className="row-main">{row.what}</span>
              <span className="row-sub">{row.value ?? ' '}</span>
              <span className="chev" aria-hidden>
                ›
              </span>
            </button>
          </li>
        ))}
        <PackRow duck={duck} />
        {volume && <VolumeRow initial={volume} />}
        <SingRow />
        {telemetry && <TelemetryRow initial={telemetry} />}
        <MenuRow what="Software" value="updates and versions" onClick={() => onGo('software')} />
        <MenuRow what="Gamepad" value="pair a pad" onClick={() => onGo('gamepad')} />
      </ul>
    </>
  );
}

function MenuRow({ what, value, onClick }: { what: string; value: string; onClick: () => void }) {
  return (
    <li>
      <button className="row" onClick={onClick}>
        <span className="row-main">{what}</span>
        <span className="row-sub">{value}</span>
        <span className="chev" aria-hidden>
          ›
        </span>
      </button>
    </li>
  );
}

/** Whether the accessory pack (rollers, NFC action cards) came with this
 *  duck, as said in setup: changed here once it arrives. Kept on this phone
 *  (`robot/looks.ts`). */
function PackRow({ duck }: { duck: DuckKey }) {
  const [has, setHas] = useState(duckHasPack(duck) === true);
  const [error, setError] = useState<string | null>(null);
  return (
    <li className="pack-row">
      <button
        className="row"
        role="switch"
        aria-checked={has}
        onClick={() => {
          setDuckHasPack(duck, !has);
          setHas(!has);
        }}
      >
        <span className="row-main">Accessory pack</span>
        <span className="row-sub">{has ? 'I have it' : 'not yet'} · rollers and NFC action cards</span>
        <span className={has ? 'switch on' : 'switch'} aria-hidden />
      </button>
      {!has && (
        <button
          className="link pack-get"
          onClick={() => {
            setError(null);
            openUrl(PACK_URL).catch((e) =>
              setError(withDetail(`Could not open the browser. The pack is at ${PACK_URL}`, e)),
            );
          }}
        >
          Get the pack
        </button>
      )}
      {error && <ErrorNote text={error} />}
    </li>
  );
}

/** Whether home shows the Sing tile: off by default, like the theremin itself. */
function SingRow() {
  const [on, setOn] = useState(showSing());
  return (
    <li>
      <button
        className="row"
        aria-pressed={on}
        onClick={() => {
          setShowSing(!on);
          setOn(!on);
        }}
      >
        <span className="row-main">Sing on the home screen</span>
        <span className="row-sub">
          {on ? 'shown' : 'hidden'} · a hand in front of the beak plays a note, on ducks with the theremin turned on
        </span>
        <span className="chev" aria-hidden>
          {on ? 'on' : 'off'}
        </span>
      </button>
    </li>
  );
}

/** The robot's anonymous usage data (section XII of the privacy charter). Shows
 *  what the robot stored, not what was tapped, so a failed call changes nothing. */
function TelemetryRow({ initial }: { initial: Telemetry }) {
  const [now, setNow] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    setBusy(true);
    try {
      setNow(await setTelemetry(!now.enabled));
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li>
      <button className="row" aria-pressed={now.enabled} disabled={busy} onClick={() => void toggle()}>
        <span className="row-main">Share anonymous usage data</span>
        <span className={error ? 'row-sub error' : 'row-sub'}>
          {error ??
            (now.enabled && !now.active
              ? 'on, but this duck is set up to send nothing'
              : `${now.enabled ? 'shared' : 'not shared'} · versions and what the duck does, never your name, place, wifi or camera`)}
        </span>
        <span className="chev" aria-hidden>
          {now.enabled ? 'on' : 'off'}
        </span>
      </button>
    </li>
  );
}

/** The speaker level, as a slider: sent while it moves, one call at a time,
 *  the newest level next — so a drag is heard without queueing every step. */
function VolumeRow({ initial }: { initial: Volume }) {
  const [level, setLevel] = useState(initial.volume);
  const [applies, setApplies] = useState(initial.applies);
  const [error, setError] = useState<string | null>(null);
  const wanted = useRef<number | null>(null);
  const busy = useRef(false);

  const send = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      while (wanted.current !== null) {
        const next = wanted.current;
        wanted.current = null;
        try {
          const stored = await setVolume(next);
          setApplies(stored.applies);
          setError(null);
          // Only when nothing newer is waiting: the thumb is ahead of the robot.
          if (wanted.current === null) setLevel(stored.volume);
        } catch (e) {
          setError(String(e));
        }
      }
    } finally {
      busy.current = false;
    }
  };

  return (
    <li>
      <div className="row volume-row">
        <span className="row-main">Volume</span>
        <div className="volume">
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={level}
            aria-label="Speaker volume"
            onChange={(e) => {
              const next = Number(e.target.value);
              setLevel(next);
              wanted.current = next;
              void send();
            }}
          />
          <span className="volume-value">{level === 0 ? 'muted' : `${level}%`}</span>
        </div>
        {error ? (
          <span className="row-sub error">{error}</span>
        ) : (
          !applies && (
            <span className="row-sub">
              This duck's speaker has no volume control — the level is kept but changes nothing.
            </span>
          )
        )}
      </div>
    </li>
  );
}

/** One of the three, full screen. `onDone` is where finishing goes back to;
 *  `onRenamed` carries a new name up to the header that shows it. */
export function SettingsStep({
  page,
  current,
  duck,
  onDone,
  onRenamed,
}: {
  page: SettingsPage;
  current: string;
  /** Which duck, for the colour kept on this phone. */
  duck: DuckKey;
  onDone: () => void;
  onRenamed: (name: string) => void;
}) {
  return (
    <div className="wizard">
      {page === 'wifi' && <WifiStep mode="settings" onDone={onDone} />}
      {page === 'name' && (
        <NameStep
          mode="settings"
          current={current}
          onDone={(name) => {
            onRenamed(name);
            onDone();
          }}
        />
      )}
      {page === 'colour' && (
        <ColourStep mode="settings" duck={duck} name={current} onDone={onDone} />
      )}
      {page === 'account' && (
        <>
          <h1>Hugging Face account</h1>
          <p className="sub">
            Signed in, your duck can be reached from anywhere and shared.
          </p>
          <Account />
        </>
      )}
    </div>
  );
}
