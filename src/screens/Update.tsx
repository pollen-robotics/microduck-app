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

import { useEffect, useRef, useState } from 'react';
import {
  updateApply,
  updateCheck,
  updateInstalled,
  updateLog,
  updateRollback,
  updateSelect,
  updateStatus,
  updateUnwatch,
  updateWatch,
  onProgress,
  type CheckResult,
  type ComponentStatus,
  type InstalledRelease,
  type LogEntry,
  type Progress,
} from '../robot/api';
import { settle } from '../robot/settle';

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
  const [history, setHistory] = useState<LogEntry[] | null>(null);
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

  /** What is on the robot, once the robot has finished putting it there.
   *
   * **Neither of the two below streams anything.** `updater/src/engine.rs`
   * says so in as many words: rollback and select "have never streamed phases
   * to a subscriber and this does not change that". So there is no progress to
   * watch and no notification to wait for — the call returns when the
   * transition is done, having restarted the daemons on the way, and this is
   * the only way the screen learns what the robot ended up on.
   *
   * Patient, because one of the daemons restarted is `btd`: the link goes away
   * mid-transition and comes back by itself, and until it does every read
   * throws. `settle` treats that as "not yet".
   */
  async function landed(want: (installed: string | null) => boolean) {
    await settle(
      updateStatus,
      (all) => {
        const now = all.find((c) => c.component === 'daemon') ?? all[0] ?? null;
        setStatus(now);
        return want(now?.installed ?? null);
      },
      { tries: 20, gap: 700 },
    );
    // The active marker in "already on the robot" moved too, so that list is
    // as stale as the line above was. Only if it was ever opened.
    if (installed !== null) {
      await settle(updateInstalled, (all) => {
        setInstalled(all);
        return true;
      });
    }
  }

  async function goBack() {
    setBusy('rolling back');
    setError(null);
    const was = status?.installed ?? null;
    try {
      await updateRollback();
      await landed((now) => now !== was);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** `success`, or the reason it was not. The variants carry their own. */
  function outcome(entry: LogEntry): string {
    if (entry.outcome === 'success') return 'worked';
    if (typeof entry.outcome === 'object' && 'rolled_back' in entry.outcome) {
      return `put back — ${entry.outcome.rolled_back.reason}`;
    }
    if (typeof entry.outcome === 'object' && 'aborted' in entry.outcome) {
      return `stopped — ${entry.outcome.aborted.reason}`;
    }
    return 'unknown';
  }

  async function readHistory() {
    setBusy('reading history');
    try {
      setHistory(await updateLog(20));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function goTo(version: string) {
    setBusy('switching');
    setError(null);
    try {
      await updateSelect(version);
      await landed((now) => now === version);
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

  /** **An apply that finished left this screen describing the release before
   *  it.** Unlike rollback and select there is a signal here — the progress
   *  stream — and this is what it is: the phases stop and the last one is
   *  `idle`. That is the moment to read again, and the only one, because the
   *  call itself returned long before the swap was done.
   *
   *  One successful read is enough: the stream has already said it is over, so
   *  there is nothing to wait for beyond the link coming back. */
  const swapping = useRef(false);
  useEffect(() => {
    if (running) {
      swapping.current = true;
      return;
    }
    if (!swapping.current) return;
    swapping.current = false;
    void landed(() => true);
  }, [running]);

  return (
    <>
      <h2>release</h2>
      {status && (
        <p className="robot">
          <strong>{status.installed ?? 'unknown'}</strong>
          <br />
          {PHASE[status.phase] ?? status.phase}
          {status.healthy === true && ' · healthy'}
          {/* **`healthy: false` on its own must not be shown to anybody**, and
              this screen was showing it. Four verdicts answer it, and one of
              them is `degraded` — the one the health gate deliberately
              *commits* a release onto, because the fault is the board's. A
              bench board with its servo supply off is not a robot whose
              release is bad, and calling it "failing its health check" is the
              bug `ComponentStatus.degraded` was added to fix. */}
          {status.healthy === false &&
            (status.degraded
              ? ' · the board, not this release'
              : ' · failing its health check')}
          {status.pinned && ` · pinned to ${status.pinned}`}
        </p>
      )}
      {/* The verdict in words, which is also where the two the booleans cannot
          tell apart end up: a `robotd` that did not answer at all, and one
          that answered in a shape `updaterd` could not parse — a robot that is
          very likely fine. Both fail the gate; only this says which. */}
      {status?.reason && <p className="sub">{status.reason}</p>}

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
            {/* Choosing one is the point of showing them: these are already on
                the board, so this downloads nothing and is gated and
                auto-reverted like any other transition. */}
            <button
              className="row"
              disabled={!!busy || r.active}
              onClick={() => void goTo(r.version)}
            >
              <span className="row-main">{r.version}</span>
              <span className="row-sub">
                {r.active ? 'running now' : 'switch to this'}
                {r.golden && ' · golden'}
                {r.source_revision && ` · ${r.source_revision.slice(0, 8)}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {installed && installed.length > 1 && (
        <button className="quiet" onClick={goBack} disabled={!!busy}>
          {busy === 'rolling back' ? 'going back…' : 'Go back to the previous release'}
        </button>
      )}
      {/* **Beside the button, because this is where the decision is made.**
          The same sentence is on the robot screen next to the health verdict,
          and that is the wrong place for it to be the only copy: somebody who
          has read "not well" and scrolled here to do something about it is
          exactly the person about to spend an update and a boot counter on a
          fault an update cannot reach. */}
      {status?.healthy === false && status.degraded && (
        <p className="sub">
          The fault is a property of the board rather than of the release it is
          running, so going back would not change it — which is why the health
          gate committed this release rather than reverting it.
        </p>
      )}

      <h2>what updates have done</h2>
      {/* **The record that survives a wiped journal.** An update that went
          wrong three boots ago is not in `journalctl -b`, and this is where
          support starts. */}
      <button className="quiet" onClick={readHistory} disabled={!!busy}>
        {busy === 'reading history' ? 'reading…' : 'Show the update history'}
      </button>
      <ul className="rows">
        {history?.map((entry, i) => (
          <li key={entry.run ?? i}>
            <span className="row">
              <span className="row-main">
                {entry.from ?? 'nothing'} → {entry.to ?? 'nothing'}
              </span>
              <span className="row-sub">
                {new Date(entry.at * 1000).toLocaleString()} · {outcome(entry)}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {history?.length === 0 && <p className="sub">This robot has never been updated.</p>}
    </>
  );
}
