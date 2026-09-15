/**
 * Updating the robot, which is M6's headline and the reason the session layer
 * had to exist first.
 *
 * **This screen watches an operation that destroys its own connection.** The
 * apply's reply comes back, and about five seconds later `btd` restarts
 * ([`restart-order.md`](restart-order.md) §1) and the link drops — during the
 * thing the user is staring at. Nothing here handles that, deliberately: the
 * session reconnects, re-authenticates and re-issues the subscription, and
 * `updaterd` replays the latest progress to a new subscriber. So progress
 * resumes on its own, and the only visible sign is the link banner blinking.
 *
 * What this screen must not do is treat a drop as a failure. There is no error
 * state for "the link went away" below, and that is the point.
 */

import { useEffect, useState } from 'react';
import {
  updateApply,
  updateCheck,
  updateInstalled,
  updateRollback,
  updateStatus,
  updateUnwatch,
  updateWatch,
  onProgress,
  type CheckResult,
  type ComponentStatus,
  type InstalledRelease,
  type Progress,
} from '../robot/api';

/** Phases, in words rather than in the engine's vocabulary. */
const PHASE: Record<string, string> = {
  idle: 'idle',
  preflight: 'checking it can',
  checking: 'looking for a release',
  downloading: 'downloading',
  verifying: 'verifying the signature',
  extracting: 'unpacking',
  running_pre_hook: 'preparing',
  swapping: 'switching over',
  running_post_hook: 'finishing up',
  applying: 'applying',
  health_gate: 'checking it is well',
  committing: 'committing',
  rolling_back: 'putting the old one back',
};

export default function Update() {
  const [status, setStatus] = useState<ComponentStatus | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [installed, setInstalled] = useState<InstalledRelease[] | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Subscribe for as long as this screen is mounted. The session re-issues it
  // after every reconnect, so this runs once rather than on link changes.
  useEffect(() => {
    void updateWatch().catch((e) => setError(String(e)));
    const stop = onProgress(setProgress);
    return () => {
      void updateUnwatch();
      void stop.then((un) => un());
    };
  }, []);

  async function refresh() {
    setBusy('reading');
    setError(null);
    try {
      const all = await updateStatus();
      setStatus(all.find((c) => c.component === 'daemon') ?? all[0] ?? null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function look() {
    setBusy('checking');
    setError(null);
    try {
      setCheck(await updateCheck());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function apply() {
    setBusy('applying');
    setError(null);
    setProgress(null);
    try {
      await updateApply();
    } catch (e) {
      // A dropped link here is expected, not a failure — the robot is mid-swap
      // and `btd` is restarting. Progress will resume when the session comes
      // back, so this is only worth showing if it is something else.
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function goBack() {
    setBusy('rolling back');
    setError(null);
    try {
      await updateRollback();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function listInstalled() {
    setBusy('listing');
    try {
      setInstalled(await updateInstalled());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  const running = progress !== null && progress.phase !== 'idle';

  return (
    <>
      <h2>release</h2>
      {status && (
        <p className="robot">
          <strong>{status.installed ?? 'unknown'}</strong>
          <br />
          {PHASE[status.phase] ?? status.phase}
          {status.healthy === true && ' · healthy'}
          {status.healthy === false && ' · failing its health check'}
          {status.pinned && ` · pinned to ${status.pinned}`}
        </p>
      )}

      {running && progress && (
        <div className="ask">
          <p className="row-main">{PHASE[progress.phase] ?? progress.phase}</p>
          {progress.percent !== null && (
            <div className="bar">
              <span style={{ width: `${progress.percent}%` }} />
            </div>
          )}
          {progress.detail && <p className="row-sub">{progress.detail}</p>}
          <p className="row-sub">
            The link may drop while this runs — the robot restarts its Bluetooth
            service on the way through. It comes back on its own.
          </p>
        </div>
      )}

      <button onClick={look} disabled={!!busy}>
        {busy === 'checking' ? 'looking…' : 'Check for an update'}
      </button>

      {error && <p className="error">{error}</p>}

      {check?.state === 'up_to_date' && (
        <p className="sub">Up to date, on {String(check.installed)}.</p>
      )}

      {check?.state === 'incompatible' && (
        <p className="sub">
          {String(check.candidate)} exists but will not run here: {String(check.reason)}
        </p>
      )}

      {check?.state === 'available' && (
        <div className="ask">
          <h2>{String(check.candidate)}</h2>
          {check.mandatory === true && <p className="row-sub">Required, not optional.</p>}
          {typeof check.changelog === 'string' && <pre>{check.changelog}</pre>}
          <button onClick={apply} disabled={!!busy}>
            {busy === 'applying' ? 'applying…' : `Install ${String(check.candidate)}`}
          </button>
        </div>
      )}

      <h2>already on the robot</h2>
      <button className="quiet" onClick={listInstalled} disabled={!!busy}>
        Show installed releases
      </button>
      <ul className="rows">
        {installed?.map((r) => (
          <li key={r.version}>
            <span className="row">
              <span className="row-main">{r.version}</span>
              <span className="row-sub">
                {r.active && 'running now'}
                {r.golden && (r.active ? ' · golden' : 'golden')}
                {r.source_revision && ` · ${r.source_revision.slice(0, 8)}`}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {installed && installed.length > 1 && (
        <button className="quiet" onClick={goBack} disabled={!!busy}>
          {busy === 'rolling back' ? 'going back…' : 'Go back to the previous release'}
        </button>
      )}
    </>
  );
}
