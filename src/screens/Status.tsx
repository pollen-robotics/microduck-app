/**
 * The robot at a glance — what `robotctl health` says, for somebody holding a
 * phone rather than a terminal.
 *
 * **A verdict, then the evidence, then one thing to do.** The verdict is the
 * robot's own (`robot.health`), never re-judged here: a screen that decided a
 * servo at 58 °C was "hot" would be inventing a threshold the robot does not
 * have. The tiles are the readings behind it, each in the largest type that
 * still fits a phone, and Drive is the one action, because it is what somebody
 * who opened a robot came to do.
 *
 * **Live, over Bluetooth.** `robot.health` is a small read, so it is asked
 * again every few seconds while this screen is open, and a dot says the
 * numbers are current. The rest — name, network, release — changes when
 * somebody changes it, so it is read on arrival and when the link comes back.
 *
 * Two rules from the protocol that a screen is the one place to get wrong:
 * **absent is not zero** (a battery not read yet is not a flat one, a loop not
 * measured yet is not at 0 Hz), and **degraded is not unhealthy** — it is the
 * board, not the release, and the words under the verdict say so.
 */

import { useEffect, useRef, useState } from 'react';
import {
  netStatus,
  onLinkState,
  osCheck,
  osStatus,
  padBatteryLow,
  padBatteryWords,
  padStatus,
  robotHealth,
  systemInfo,
  throttled,
  type Health,
  type NetStatus,
  type OsStatus,
  type PadStatus,
  type SystemInfo,
} from '../robot/api';
import { versionOf } from './Software';
import ErrorNote from './ErrorNote';
import DuckMark from './DuckMark';
import type { PhotoWatch } from '../robot/photos';

/** How often to read `robot.health` while the screen is open. */
const POLL_MS = 3000;

/** An IMU that has given back the same reading this many times running has
 *  frozen — `ImuHealth::FROZEN_RUN`. */
const FROZEN_RUN = 25;

/** Uptime, in the largest unit that is still honest. */
function uptime(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} days`;
}

type Tone = 'ok' | 'warn' | 'bad' | 'quiet';

function Stat({
  label,
  value,
  unit,
  sub,
  tone = 'quiet',
  gauge,
  onClick,
}: {
  label: string;
  value: string;
  unit?: string;
  sub?: string;
  tone?: Tone;
  /** 0–100, for a bar under the value. */
  gauge?: number;
  /** Makes the tile a button, with a chevron saying so. */
  onClick?: () => void;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    // No class for the quiet tone: `stat quiet` on a button matched
    // `button.quiet` and lost the tile's padding.
    <Tag
      className={`stat${tone !== 'quiet' ? ` ${tone}` : ''}${onClick ? ' tappable' : ''}`}
      onClick={onClick}
    >
      {onClick && (
        <span className="chev" aria-hidden>
          ›
        </span>
      )}
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        {unit && <span className="stat-unit">{unit}</span>}
      </span>
      {gauge !== undefined && (
        <span className="gauge" aria-hidden>
          <span style={{ width: `${Math.max(0, Math.min(100, gauge))}%` }} />
        </span>
      )}
      {sub && <span className="stat-sub">{sub}</span>}
    </Tag>
  );
}

export default function Status({
  onDrive,
  onSoftware,
  onGamepad,
  onJoinWifi,
  onSettings,
  photos,
  onPhotos,
}: {
  onDrive: () => void;
  onSoftware: () => void;
  onGamepad: () => void;
  /** Straight to the wifi step: the one setting this page has a reason to
   *  send somebody to, since Drive needs it. */
  onJoinWifi: () => void;
  onSettings: () => void;
  /** The duck's photos, watched by `App` for the whole app. */
  photos: PhotoWatch;
  onPhotos: () => void;
}) {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [net, setNet] = useState<NetStatus | null>(null);
  const [os, setOs] = useState<OsStatus | null>(null);
  const [pads, setPads] = useState<PadStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** When `robot.health` last answered, for the "live" dot. */
  const [fresh, setFresh] = useState(false);
  const failures = useRef(0);

  async function readAll() {
    // One after another: they share one characteristic, so firing them at once
    // only queues them and makes a failure harder to place.
    try {
      setInfo(await systemInfo());
      setHealth(await robotHealth());
      setNet(await netStatus());
      setError(null);
      setFresh(true);
    } catch (e) {
      setError(String(e));
    }
    // The release is a nice-to-have: a robot whose updater is restarting
    // should not turn the whole page into an error.
    try {
      setOs(await osStatus());
    } catch {
      setOs(null);
    }
    await readPads();
  }

  /** The pads, likewise optional: a robot that cannot say still has a page. */
  async function readPads() {
    try {
      setPads(await padStatus());
    } catch {
      setPads(null);
    }
  }

  // Ask the update server once per visit, after everything else has been
  // read: it is the slowest call here and the least urgent. A failure is
  // silent — no network for the robot means no banner, which is right.
  useEffect(() => {
    const timer = setTimeout(() => {
      void osCheck()
        .then(setOs)
        .catch(() => {});
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    void readAll();
    const stop = onLinkState((state) => {
      if (state === 'up') void readAll();
      if (state !== 'up') setFresh(false);
    });
    return () => {
      void stop.then((un) => un());
    };
  }, []);

  useEffect(() => {
    let gone = false;
    let tick = 0;
    const timer = setInterval(() => {
      // A pad being switched on is worth seeing within seconds, not on the
      // next visit; every other health read is often enough for that.
      tick += 1;
      if (tick % 2 === 0) void readPads();
      void robotHealth()
        .then((h) => {
          if (gone) return;
          failures.current = 0;
          setHealth(h);
          setFresh(true);
        })
        .catch(() => {
          // One missed read is the radio; a few in a row is the robot gone.
          failures.current += 1;
          if (!gone && failures.current >= 2) setFresh(false);
        });
    }, POLL_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, []);

  const verdict: { tone: Tone; word: string } | null = health
    ? health.healthy
      ? { tone: 'ok', word: 'All good' }
      : health.degraded
        ? { tone: 'warn', word: 'Degraded' }
        : { tone: 'bad', word: 'Needs attention' }
    : null;

  const battery = health?.battery;
  const loop = health?.control_loop;
  const imu = health?.imu;
  const bus = health?.bus;
  // Absent when every servo answers, which is the usual case.
  const silent = bus?.missing ?? [];
  const throttle = health?.cpu_throttle && throttled(health.cpu_throttle) ? health.cpu_throttle : null;
  const onWifi = !!net?.ip4;
  const pad = pads?.pads.find((p) => p.connected) ?? null;
  const update =
    os?.available && os.available.build !== os.installed_build ? os.available : null;
  // A check passes through `checking` for a second; that is not an update.
  const updating = !!os && ['downloading', 'installing', 'rebooting'].includes(os.phase);

  return (
    <div className="status">
      <section className={`hero-card ${verdict?.tone ?? 'quiet'}`}>
        <DuckMark big />
        <div className="hero-text">
          <span className="verdict">
            <span className={`dot ${fresh ? 'live' : 'stale'}`} />
            {verdict?.word ?? 'Reading…'}
          </span>
          {health?.reason && <span className="reason">{health.reason}</span>}
          {health && !health.healthy && health.degraded && (
            <span className="reason">
              The board, not the software — updating or going back will not change it.
            </span>
          )}
        </div>
      </section>

      <button className="primary drive" onClick={onDrive} disabled={!onWifi}>
        Drive
      </button>
      {net && !onWifi && (
        <>
          <p className="sub center">
            Driving streams video over wifi, and this duck is not on a network.
          </p>
          <button className="secondary" onClick={onJoinWifi}>
            Connect it to wifi
          </button>
        </>
      )}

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

      <div className="stats">
        <Stat
          label="Battery"
          value={battery ? `${Math.round(battery.percent)}` : '—'}
          unit={battery ? '%' : undefined}
          sub={battery ? `${battery.volts.toFixed(2)} V` : 'not read yet'}
          gauge={battery?.percent}
          tone={battery ? (battery.percent <= 20 ? 'bad' : 'quiet') : 'quiet'}
        />
        <Stat
          label="Motors"
          value={health?.motors ? `${Math.round(health.motors.max_c)}` : '—'}
          unit={health?.motors ? '°C' : undefined}
          sub={
            health?.motors
              ? `hottest: ${health.motors.hottest.replace(/_/g, ' ')}`
              : 'not read yet'
          }
        />
        <Stat
          label="Board"
          value={typeof health?.cpu_temp_c === 'number' ? `${Math.round(health.cpu_temp_c)}` : '—'}
          unit={typeof health?.cpu_temp_c === 'number' ? '°C' : undefined}
          sub={
            throttle
              ? `slowed to ${Math.round(throttle.khz / 1000)} MHz`
              : health
                ? 'full speed'
                : undefined
          }
          tone={throttle ? 'bad' : 'quiet'}
        />
        <Stat
          label="Control loop"
          value={loop?.achieved_hz != null ? `${Math.round(loop.achieved_hz)}` : '—'}
          unit={loop?.achieved_hz != null ? 'Hz' : undefined}
          sub={
            loop
              ? `of ${Math.round(loop.target_hz)} Hz${loop.missed > 0 ? ` · ${loop.missed} missed` : ''}`
              : 'not running'
          }
        />
        <Stat
          label="Servos"
          value={
            !bus
              ? '—'
              : silent.length > 0
                ? `${silent.length} silent`
                : bus.consecutive_errors > 0
                  ? 'errors'
                  : 'OK'
          }
          sub={
            bus && silent.length > 0
              ? `ids ${silent.join(', ')}`
              : bus && bus.consecutive_errors > 0
                ? `${bus.consecutive_errors} failed reads`
                : bus
                  ? 'all answering'
                  : undefined
          }
          tone={bus && (silent.length > 0 || bus.consecutive_errors > 0) ? 'bad' : 'quiet'}
        />
        <Stat
          label="IMU"
          value={
            !imu
              ? '—'
              : imu.missing
                ? 'Silent'
                : imu.consecutive_stale_blocks >= FROZEN_RUN
                  ? 'Frozen'
                  : imu.ready
                    ? 'OK'
                    : 'Starting'
          }
          sub={imu?.missing ? 'is it plugged in?' : imu ? 'balance sensor' : undefined}
          tone={imu && (imu.missing || imu.consecutive_stale_blocks >= FROZEN_RUN) ? 'bad' : 'quiet'}
        />
        <Stat
          label="Wifi"
          value={net?.ssid ?? (net ? 'None' : '—')}
          sub={
            net?.ip4
              ? `${net.ip4}${net.signal !== null && net.signal !== undefined ? ` · ${net.signal}%` : ''}`
              : net
                ? 'not connected'
                : undefined
          }
          tone={net && !net.ip4 ? 'warn' : 'quiet'}
          onClick={onJoinWifi}
        />
        <Stat
          label="Gamepad"
          value={!pads ? '—' : pad ? 'Connected' : pads.pads.length > 0 ? 'Off' : 'None'}
          sub={
            !pads
              ? undefined
              : pad
                ? pad.battery
                  ? `${pad.name || pad.mac} · ${padBatteryWords(pad.battery)}`
                  : pad.name || pad.mac
                : pads.pads.length > 0
                  ? 'paired · switch it on'
                  : 'tap to pair one'
          }
          tone={pad ? (pad.battery && padBatteryLow(pad.battery) ? 'warn' : 'ok') : 'quiet'}
          onClick={onGamepad}
        />
        <Stat
          label="Photos"
          value={
            photos.tooOld ? '—' : photos.photos ? String(photos.photos.length) : '—'
          }
          sub={
            photos.tooOld
              ? 'update the duck'
              : photos.unseen > 0
                ? `${photos.unseen} new`
                : photos.photos?.length === 0
                  ? 'touch the e-ink to its head'
                  : photos.photos
                    ? 'on the duck'
                    : undefined
          }
          tone={photos.unseen > 0 ? 'ok' : 'quiet'}
          onClick={onPhotos}
        />
        <Stat
          label="Software"
          value={os ? versionOf(os, os.installed_build) : '—'}
          sub={
            update
              ? `${update.version} available`
              : info
                ? `up ${uptime(info.uptime_seconds)}`
                : undefined
          }
          tone={update ? 'warn' : 'quiet'}
          onClick={onSoftware}
        />
      </div>

      {error && <ErrorNote text={error} />}
      <button className="secondary settings" onClick={onSettings}>
        Settings
      </button>
      {info?.serial && <p className="sub center foot">serial {info.serial}</p>}
    </div>
  );
}
