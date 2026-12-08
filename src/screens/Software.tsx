/**
 * What the robot runs, and putting a newer one on it.
 *
 * **A release is a whole OS image.** Every robot runs the `microduck_yocto`
 * image, which has two root filesystem slots: an update downloads a signed
 * bundle into the slot that is not booted and reboots into it, and the
 * bootloader goes back to the old slot by itself if the new one does not come
 * up (`updater-design.md` §11 in the daemon repo). The daemon is inside the
 * image, so there is no separate daemon update here — that path is for dev
 * boards and `robotctl`.
 *
 * **Nothing streams, and the screen outlives its own connection.** `os.apply`
 * answers once the download is under way; after that the only way to know
 * where it is, is to read `os.status` again. At `rebooting` the link goes away
 * for as long as the robot takes to boot, so a read that fails while
 * following an update means "not back yet", never "broken". The session
 * reconnects on the next call, and `last_result` says how it ended.
 *
 * **From 1.5.0 the duck also updates itself**, from Pollen's fleet server: it
 * installs in the background and never reboots, so the new version starts at
 * the next restart. Its `os.status` then carries `auto_updates` and `ring`, and
 * this screen shows the owner's switch. A 1.4.2 duck has neither field, never
 * updates by itself, and gets the screen as it was.
 */

import { useEffect, useRef, useState } from 'react';
import {
  hasAutoUpdates,
  osApply,
  osCheck,
  osSet,
  osStatus,
  osSwitch,
  type OsBuild,
  type OsRing,
  type OsStatus,
} from '../robot/api';
import ErrorNote from './ErrorNote';

/** Phases, in words rather than in the script's vocabulary. */
const PHASE: Record<string, string> = {
  idle: 'Idle',
  checking: 'Asking for the newest version',
  downloading: 'Downloading',
  installing: 'Installing',
  rebooting: 'Rebooting into it',
};

/** How often to read while an update runs. The robot does the work; this only
 *  looks, so there is no reason to look more often than a person would. */
const POLL_MS = 2000;

/** A build by the name a person reads: its version, if the channel lists it,
 *  else the build id, else "flashed" — a slot written from a card rather than
 *  by an update has no build at all. */
export function versionOf(status: OsStatus, build: string | null): string {
  if (!build) return 'flashed';
  return status.builds.find((b) => b.build === build)?.version ?? build;
}

/** A slot's contents by name, **the robot's own 8090 page's rule**, so the
 *  two say the same thing about the same slot: a slot written by flashing a
 *  card has no build and is "the flashed image"; a published build is its
 *  version, with the build id unless the version already carries it. */
export function slotName(status: OsStatus, build: string | null): string {
  if (!build) return 'the flashed image';
  const b = status.builds.find((x) => x.build === build);
  if (!b) return `Build ${build}`;
  return b.version.includes(build) ? b.version : `${b.version} (${build})`;
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6)} MB`;
}

/** A pending "are you sure", named by what it would do. Inline rather than a
 *  `confirm()` dialog, as on the other screens that reboot the robot. */
type Ask = { kind: 'switch' } | { kind: 'restart' } | { kind: 'build'; build: OsBuild } | null;

export default function Software() {
  const [status, setStatus] = useState<OsStatus | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [showBuilds, setShowBuilds] = useState(false);
  /** Following an update: keep reading until the robot is idle again, through
   *  the reboot. Set by starting one here, and by finding one running that
   *  something else started — the LAN page, `duckctl`, another phone. */
  const [following, setFollowing] = useState(false);
  /** Whether the robot has been seen at work since following began: a phase
   *  that is not idle, or the link going away, which is the reboot. Until then
   *  an idle read is the moment before the work, not the end of it. */
  const sawWork = useRef(false);
  /** Whether this screen started the update it follows. One it did not start,
   *  on a duck that updates itself, is most likely the fleet's, which does not
   *  reboot at the end. */
  const startedHere = useRef(false);

  /** An update under way: what to follow through the reboot. **Not
   *  `checking`** — a check is a question, answered in a second, and treating
   *  it as work set the screen following and then, at idle, cleared the "up
   *  to date" it had just earned. */
  const WORK = ['downloading', 'installing', 'rebooting'];

  function take(now: OsStatus) {
    setStatus(now);
    if (WORK.includes(now.phase)) {
      sawWork.current = true;
      setFollowing(true);
    }
  }

  // Read, then ask the server straight away: somebody who opened this page
  // wants to know whether there is something newer, and a button to find out
  // is a press for something already asked. Not while an update is running —
  // the robot answers a check then with a refusal, not news.
  useEffect(() => {
    void (async () => {
      setBusy('reading');
      try {
        const now = await osStatus();
        take(now);
        if (now.phase === 'idle') {
          setBusy('checking');
          take(await osCheck());
          setChecked(true);
        }
      } catch (e) {
        setError(String(e));
      } finally {
        setBusy(null);
      }
    })();
  }, []);

  useEffect(() => {
    if (!following) return;
    let stopped = false;
    /** Idle reads in a row with nothing seen happening. A refusal comes back as
     *  an error from the call itself, so this is only a backstop. */
    let quiet = 0;
    const timer = setInterval(() => {
      void osStatus()
        .then((now) => {
          if (stopped) return;
          setStatus(now);
          if (now.phase !== 'idle') {
            sawWork.current = true;
            return;
          }
          quiet += 1;
          if (sawWork.current || quiet >= 10) {
            setFollowing(false);
            startedHere.current = false;
            setChecked(false);
          }
        })
        .catch(() => {
          // The reboot, or the link catching up after it. Not an error.
          sawWork.current = true;
        });
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [following]);

  /** Start an update or a switch, then follow it whatever the reply's phase. */
  async function act(what: string, call: () => Promise<OsStatus>) {
    setBusy(what);
    setError(null);
    setAsk(null);
    try {
      const now = await call();
      startedHere.current = true;
      sawWork.current = now.phase !== 'idle';
      setStatus(now);
      setFollowing(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function check() {
    setBusy('checking');
    setError(null);
    try {
      take(await osCheck());
      setChecked(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  if (!status) {
    return (
      <div className="software">
        <h1>Software</h1>
        {busy && <p className="sub">Reading…</p>}
        {error && <ErrorNote text={error} />}
      </div>
    );
  }

  const running = following || WORK.includes(status.phase);
  const locked = !!busy || running;
  const newer =
    status.available && status.available.build !== status.installed_build
      ? status.available
      : null;
  const other = status.other;
  /** The newer build is already in the other slot and can boot: put there by
   *  the fleet, or by an install whose reboot never came. A restart is all it
   *  takes, and needs no network — `os.switch`, not `os.apply`. */
  const staged = !!newer && !!other?.good && other.build === newer.build;
  const automatic = hasAutoUpdates(status) && !startedHere.current;
  // `good` alone, as the robot's own 8090 page decides it. A slot written by
  // flashing a card has no build id (`""`) and is still bootable once it has
  // started healthy — which is the usual state of the slot the robot was
  // flashed into before its first update.
  const canGoBack = !!other?.slot && other.good;
  /** The other slot by what it holds, as the 8090 page names it. */
  const otherName = slotName(status, other?.build ?? null);
  /** Every published build but the one running, newest first. */
  const builds = status.builds.filter((b) => b.build !== status.installed_build).reverse();

  return (
    <div className="software">
      <h1>Software</h1>

      <section className="card-block">
        <span className="stat-label">Running</span>
        <span className="big-version">{versionOf(status, status.installed_build)}</span>
        <span className="stat-sub">
          {[
            status.slot && `slot ${status.slot}`,
            status.channel && `${status.channel} channel`,
            status.installed_build && `build ${status.installed_build}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {status.last_result && (
          <span className="stat-sub">Last update: {status.last_result}</span>
        )}
      </section>

      {running ? (
        <section className="card-block accent">
          <span className="row-main">{PHASE[status.phase] ?? status.phase}…</span>
          {status.phase === 'downloading' && (
            <span className="gauge">
              <span style={{ width: `${status.progress}%` }} />
            </span>
          )}
          {status.message && <span className="stat-sub">{status.message}</span>}
          <span className="stat-sub">
            {automatic
              ? 'An automatic update installs in the background, and the duck can be used meanwhile. It starts the next time the duck restarts.'
              : 'The duck reboots at the end and the connection drops until it is back — a minute or two.'}{' '}
            If the new version does not start, it goes back to this one by itself.
          </span>
        </section>
      ) : staged ? (
        <section className="card-block accent">
          <span className="stat-label">Ready to start</span>
          <span className="big-version">{newer!.version}</span>
          <span className="stat-sub">
            Already installed: it starts the next time the duck restarts, or now.
          </span>
          {ask?.kind === 'restart' ? (
            <div className="ask">
              <p className="row-main">Restart into {newer!.version}?</p>
              <p className="row-sub">
                Nothing is downloaded: the duck restarts into what slot {other!.slot} already
                holds, and is gone for a minute.
              </p>
              <button onClick={() => void act('switching', osSwitch)} disabled={locked}>
                {busy === 'switching' ? 'Restarting…' : 'Restart'}
              </button>
              <button className="quiet" onClick={() => setAsk(null)}>
                Cancel
              </button>
            </div>
          ) : (
            <button
              className="primary"
              onClick={() => setAsk({ kind: 'restart' })}
              disabled={locked}
            >
              Restart into {newer!.version}
            </button>
          )}
        </section>
      ) : newer ? (
        <section className="card-block accent">
          <span className="stat-label">Update available</span>
          <span className="big-version">{newer.version}</span>
          <span className="stat-sub">
            {megabytes(newer.size)} to download, then the duck reboots into it.
          </span>
          <button
            className="primary"
            onClick={() => void act('installing', () => osApply())}
            disabled={locked}
          >
            {busy === 'installing' ? 'Starting…' : `Install ${newer.version}`}
          </button>
        </section>
      ) : (
        <>
          {/* The answer, as plainly as the question: a card that says so,
              rather than a grey line under the button that asked. */}
          {checked && busy !== 'checking' && (
            <section className="card-block uptodate">
              <span className="verdict">✓ Up to date</span>
              <span className="stat-sub">
                This is the newest version
                {status.channel ? ` on the ${status.channel} channel` : ''}.
              </span>
            </section>
          )}
          <button className="secondary" onClick={check} disabled={locked}>
            {busy === 'checking' ? 'Checking…' : checked ? 'Check again' : 'Check for updates'}
          </button>
        </>
      )}

      {error && <ErrorNote text={error} />}

      {!running && hasAutoUpdates(status) && (
        <AutoUpdates status={status} onStatus={setStatus} locked={locked} />
      )}

      {!running && (
        <>
          <h2>Slots</h2>
          <div className="stats">
            <div className="stat slot-card booted">
              <span className="stat-label">
                Slot {status.slot ?? '?'} · running
              </span>
              <span className="slot-name">{slotName(status, status.installed_build)}</span>
            </div>
            <div className="stat slot-card standby">
              <span className="stat-label">
                Slot {other?.slot || '?'} · standby
              </span>
              <span className="slot-name">
                {other?.slot ? slotName(status, other.build) : 'Empty'}
              </span>
              <span className="stat-sub">
                {other?.good ? 'Started healthy.' : 'Not marked healthy, so it cannot be booted.'}
              </span>
            </div>
          </div>
          {canGoBack &&
            (ask?.kind === 'switch' ? (
              <div className="ask">
                <p className="row-main">
                  Boot slot {other!.slot} — {otherName}?
                </p>
                <p className="row-sub">
                  Nothing is downloaded: the duck restarts into what slot {other!.slot}{' '}
                  already holds, and is gone for a minute.
                </p>
                <button onClick={() => void act('switching', osSwitch)} disabled={locked}>
                  Boot slot {other!.slot}
                </button>
                <button className="quiet" onClick={() => setAsk(null)}>
                  Cancel
                </button>
              </div>
            ) : (
              <button
                className="secondary"
                onClick={() => setAsk({ kind: 'switch' })}
                disabled={locked}
              >
                Boot slot {other!.slot}
              </button>
            ))}

          {builds.length > 0 && (
            <>
              <button
                className="quiet"
                onClick={() => setShowBuilds(!showBuilds)}
                disabled={locked}
              >
                {showBuilds ? 'Hide other versions' : 'Install a different version'}
              </button>
              {showBuilds && (
                <ul className="rows">
                  {builds.map((b) => (
                    <li key={b.build}>
                      {ask?.kind === 'build' && ask.build.build === b.build ? (
                        <div className="ask">
                          <p className="row-main">Download {b.version} and reboot into it?</p>
                          <button
                            onClick={() => void act('installing', () => osApply(b.build))}
                            disabled={locked}
                          >
                            Install {b.version}
                          </button>
                          <button className="quiet" onClick={() => setAsk(null)}>
                            Cancel
                          </button>
                        </div>
                      ) : (
                        // Older versions are allowed on purpose: naming one is
                        // how a duck goes back further than the other slot.
                        <button
                          className="row"
                          disabled={locked}
                          onClick={() => setAsk({ kind: 'build', build: b })}
                        >
                          <span className="row-main">{b.version}</span>
                          <span className="row-sub">
                            build {b.build}
                            {b.build === other?.build && ' · in the other slot'}
                          </span>
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

/** The owner's say over the fleet's updates, on a duck whose image has it.
 *  Shows what the duck answered, not what was tapped, so a refused call
 *  changes nothing on screen. Hidden while an update runs, so the BUSY the
 *  duck would answer then does not come from here. */
function AutoUpdates({
  status,
  onStatus,
  locked,
}: {
  status: OsStatus;
  onStatus: (s: OsStatus) => void;
  locked: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const auto = status.auto_updates !== false;
  const ring: OsRing = status.ring ?? 'none';

  const set = async (p: { autoUpdates?: boolean; ring?: OsRing }) => {
    setBusy(true);
    try {
      onStatus(await osSet(p));
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h2>Automatic updates</h2>
      <ul className="rows menu">
        <li>
          <button
            className="row"
            aria-pressed={auto}
            disabled={busy || locked}
            onClick={() => void set({ autoUpdates: !auto })}
          >
            <span className="row-main">Enable automatic updates</span>
            <span className={error ? 'row-sub error' : 'row-sub'}>
              {error ??
                (auto
                  ? 'in the background · a new version starts the next time the duck restarts'
                  : 'off · the duck keeps this version until you install one here')}
            </span>
            <span className="chev" aria-hidden>
              {auto ? 'on' : 'off'}
            </span>
          </button>
        </li>
        <li>
          {/* Alpha is Pollen's own ducks, set by Pollen: shown, and left by the
              same tap, but not offered. */}
          <button
            className="row"
            aria-pressed={ring !== 'none'}
            disabled={busy || locked}
            onClick={() => void set({ ring: ring === 'none' ? 'beta-tester' : 'none' })}
          >
            <span className="row-main">
              Beta tester{ring === 'alpha-tester' && ' [alpha mode]'}
            </span>
            <span className="row-sub">
              {ring === 'alpha-tester'
                ? "alpha tester · one of Pollen's own ducks, first to get a new version"
                : ring === 'beta-tester'
                  ? 'beta tester · a new version comes before everyone else, and may be rougher'
                  : 'off · a new version comes once it has been tried on other ducks'}
            </span>
            <span className="chev" aria-hidden>
              {ring === 'none' ? 'off' : 'on'}
            </span>
          </button>
        </li>
      </ul>
    </>
  );
}
