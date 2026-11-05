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
 */

import { useEffect, useRef, useState } from 'react';
import { osApply, osCheck, osStatus, osSwitch, type OsBuild, type OsStatus } from '../robot/api';

/** Phases, in words rather than in the script's vocabulary. */
const PHASE: Record<string, string> = {
  idle: 'idle',
  checking: 'asking for the newest build',
  downloading: 'downloading',
  installing: 'installing into the other slot',
  rebooting: 'rebooting into it',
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

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1e6)} MB`;
}

/** A pending "are you sure", named by what it would do. Inline rather than a
 *  `confirm()` dialog, as on the other screens that reboot the robot. */
type Ask = { kind: 'switch' } | { kind: 'build'; build: OsBuild } | null;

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

  function take(now: OsStatus) {
    setStatus(now);
    if (now.phase !== 'idle') {
      sawWork.current = true;
      setFollowing(true);
    }
  }

  useEffect(() => {
    void (async () => {
      setBusy('reading');
      try {
        take(await osStatus());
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
      <>
        <h2>software</h2>
        {busy && <p className="sub">reading…</p>}
        {error && <p className="error">{error}</p>}
      </>
    );
  }

  const running = following || status.phase !== 'idle';
  const locked = !!busy || running;
  const newer =
    status.available && status.available.build !== status.installed_build
      ? status.available
      : null;
  const other = status.other;
  const canGoBack = !!other?.build && other.good;
  /** Every published build but the one running, newest first. */
  const builds = status.builds.filter((b) => b.build !== status.installed_build).reverse();

  return (
    <>
      <h2>software</h2>
      <p className="robot">
        <strong>{versionOf(status, status.installed_build)}</strong>
        <br />
        {status.slot && `slot ${status.slot}`}
        {status.channel && ` · ${status.channel} channel`}
        {status.installed_build && ` · build ${status.installed_build}`}
      </p>
      {status.last_result && <p className="sub">Last update: {status.last_result}</p>}

      {running && (
        <div className="ask">
          <p className="row-main">{PHASE[status.phase] ?? status.phase}</p>
          {status.phase === 'downloading' && (
            <div className="bar">
              <span style={{ width: `${status.progress}%` }} />
            </div>
          )}
          {status.message && <p className="row-sub">{status.message}</p>}
          <p className="row-sub">
            The robot reboots at the end, and the link drops until it is back. If
            the new image does not come up, it boots the old one by itself.
          </p>
        </div>
      )}

      <button onClick={check} disabled={locked}>
        {busy === 'checking' ? 'looking…' : 'Check for an update'}
      </button>

      {error && <p className="error">{error}</p>}

      {checked && !running && !newer && status.available && (
        <p className="sub">Up to date, on {versionOf(status, status.installed_build)}.</p>
      )}

      {newer && !running && (
        <div className="ask">
          <h2>{newer.version}</h2>
          <p className="row-sub">
            {megabytes(newer.size)} to download, then the robot reboots into it.
          </p>
          <button onClick={() => void act('installing', () => osApply())} disabled={locked}>
            {busy === 'installing' ? 'starting…' : `Install ${newer.version}`}
          </button>
        </div>
      )}

      <h2>going back</h2>
      {canGoBack ? (
        ask?.kind === 'switch' ? (
          <div className="ask">
            <p className="row-main">
              Reboot into {versionOf(status, other!.build)}, in slot {other!.slot}?
            </p>
            <p className="row-sub">Nothing is downloaded. The robot is gone for a minute.</p>
            <button onClick={() => void act('switching', osSwitch)} disabled={locked}>
              Reboot into it
            </button>
            <button className="quiet" onClick={() => setAsk(null)}>
              cancel
            </button>
          </div>
        ) : (
          <button className="quiet" onClick={() => setAsk({ kind: 'switch' })} disabled={locked}>
            Go back to {versionOf(status, other!.build)}
          </button>
        )
      ) : (
        // A flashed slot, an empty one, or one that never booted healthy: the
        // image refuses to switch to any of them, so the button is not offered.
        <p className="sub">The other slot holds nothing this robot can go back to.</p>
      )}

      {builds.length > 0 && (
        <>
          <button className="quiet" onClick={() => setShowBuilds(!showBuilds)} disabled={locked}>
            {showBuilds ? 'Hide other builds' : 'Install a different build'}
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
                        cancel
                      </button>
                    </div>
                  ) : (
                    // Older builds are allowed on purpose: naming one is how a
                    // robot goes back further than the other slot reaches.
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
  );
}
