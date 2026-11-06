/**
 * Signing the robot in to a Hugging Face account.
 *
 * This is what makes a duck reachable from outside its own LAN, and BLE is not
 * just *a* transport for it but the only one that works on a robot fresh out of
 * a box: no wifi means no console to open and no network to open it from. So
 * joining a network and signing in is one flow on one radio, which is the shape
 * `btd/src/route.rs` argues for at length.
 *
 * **Two rules come from the protocol, and both were learned expensively by the
 * app we are not copying.**
 *
 * *Lead with the code, and never open a browser by yourself.* Auto-switching to
 * Safari hid the code before the user could read it, and Hugging Face's device
 * page asks them to type it anyway. `verification_uri_complete` is RFC 8628's
 * "page that needs no code" — HF does not send a real one, so it is somewhere
 * to send them, never "the code is handled".
 *
 * *A dropped link here is expected, not an error.* Leaving the app to approve
 * the code backgrounds it and iOS tears the GATT link down. That is fine: the
 * robot does the polling, so nothing needs the link while the user is away. We
 * poll `account.status` when they come back, and the session reconnects
 * underneath without being asked.
 */

import { useEffect, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  accountLogin,
  accountLogout,
  accountStatus,
  type AccountLogin,
  type AccountStatus,
} from '../robot/api';

/** How often to re-ask while a code is outstanding. The robot polls Hugging
 *  Face itself; this is only how quickly the screen notices it succeeded. */
const POLL_MS = 4000;

export default function Account({ onDone }: { onDone?: () => void } = {}) {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** Whether a sign-in was started from this screen. `last_error` is the
   *  robot's memory of its *last* attempt, which may be days old and somebody
   *  else's; shown on arrival it read as "this failed" before anything had
   *  been tried. */
  const [started, setStarted] = useState(false);

  async function refresh() {
    try {
      setStatus(await accountStatus());
      setError(null);
    } catch (e) {
      // A link that went away mid-poll is the expected case here, not a fault
      // worth showing — the session is already reconnecting.
      setError(String(e));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  // Only while a code is outstanding. A signed-in robot needs no polling, and
  // an idle one needs none either.
  const pending = status?.login ?? null;
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [pending?.user_code]);

  async function signIn(force: boolean) {
    setStarted(true);
    setBusy('starting');
    setError(null);
    try {
      await accountLogin(force);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function signOut() {
    setBusy('signing out');
    setError(null);
    try {
      await accountLogout();
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  /** Copy the code, then open the page — **one tap, and only on a tap.**
   *
   *  Hugging Face's device page prefills nothing, so the code has to travel
   *  with the person, and the clipboard is how: they arrive and paste. Opening
   *  the browser on its own, as soon as a code exists, is what
   *  `duck-ipc-proto` warns against — the Reachy Mini app did it, and the
   *  browser covered the code before anyone had read it. A press means they
   *  are ready to go. */
  async function copyAndOpen(login: AccountLogin) {
    await copy(login.user_code);
    try {
      await openUrl(login.verification_uri_complete || login.verification_uri);
    } catch (e) {
      setError(`Could not open the browser: ${String(e)}`);
    }
  }

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the code is on screen regardless,
      // which is the thing that matters.
    }
  }

  const account = status?.account ?? null;
  const expired =
    !!account && typeof account.expires_in === 'number' && account.expires_in < 0;

  return (
    <>
      {account && !pending && (
        <div className="card-block">
          <span className="stat-label">Signed in as</span>
          <span className="big-version">{account.username}</span>
          <span className="stat-sub">
            {expired
              ? 'Its sign-in has expired — it has not been online in a while.'
              : 'Your duck can be reached from anywhere.'}
          </span>
        </div>
      )}

      {pending && (
        <div className="card-block accent">
          <span className="stat-label">Your code</span>
          {/* The code, as large as the screen will allow: everything here is
              arranged so it is read before anything else. */}
          <p className="code" onClick={() => void copy(pending.user_code)}>
            {pending.user_code}
          </p>
          <button className="primary" onClick={() => void copyAndOpen(pending)}>
            Copy code &amp; open Hugging Face
          </button>
          <span className="stat-sub">
            Paste it on the page and approve. The duck does the waiting, so you can come
            back here whenever.
            {typeof pending.expires_in === 'number' &&
              ` The code is good for about ${Math.max(0, Math.round(pending.expires_in / 60))} min.`}
          </span>
          <button className="quiet" onClick={() => void copy(pending.user_code)}>
            {copied ? 'Copied' : `Copy only — to type it at ${pending.verification_uri}`}
          </button>
        </div>
      )}

      {started && status?.last_error && !pending && (
        <p className="error">That did not work: {status.last_error}</p>
      )}
      {error && <p className="error">{error}</p>}

      {/* **One obvious next step for each state.** Signed in: carry on. Not
          signed in: sign in. Taking the duck over for another account is
          possible but never the big button — it replaces the owner. */}
      {!pending &&
        (account ? (
          onDone && (
            <button className="primary" onClick={onDone}>
              Continue
            </button>
          )
        ) : (
          <button
            className="primary"
            onClick={() => void signIn(false)}
            disabled={!!busy || status === null}
          >
            {busy === 'starting' ? 'Starting…' : 'Sign in with Hugging Face'}
          </button>
        ))}

      <div className="actions">
        {account && !pending && (
          <button className="quiet" onClick={() => void signIn(true)} disabled={!!busy}>
            Use another account
          </button>
        )}
        {account && !pending && (
          <button className="quiet" onClick={signOut} disabled={!!busy}>
            {busy === 'signing out' ? 'Signing out…' : 'Sign out'}
          </button>
        )}
        {!account && onDone && (
          <button className="quiet" onClick={onDone}>
            Skip for now
          </button>
        )}
      </div>
    </>
  );
}
