/**
 * Wifi, which is the reason this app exists.
 *
 * `app-path-design.md` §2.2: a board arrives somewhere new, the wifi it knows
 * is not there, and nothing on the network can reach it. An app that needed the
 * LAN to change a setting could not fix the setting keeping the robot off the
 * LAN. This screen is the way out of that, and it is why the transport is a
 * radio rather than the network.
 *
 * **The passphrase typed here crosses an unencrypted link** — §5.5, §8.1. That
 * is the blocker which closes before a robot is handed to anyone, and nothing
 * on this screen can close it.
 */

import { useEffect, useState } from 'react';
import {
  netConnect,
  netForget,
  netScan,
  netStatus,
  type NetStatus,
  type Network,
} from '../robot/api';

/** What a `state` means to someone who is not holding the design doc. */
const EXPLAIN: Record<NetStatus['state'], string> = {
  connected: 'on a network',
  connecting: 'joining…',
  disconnected: 'not on a network',
  // Not a network problem but a provisioning one: the board is still on
  // netplan and has never been migrated (§2).
  unavailable: 'no wifi device — this board needs migrating to NetworkManager',
};

export default function Wifi() {
  const [status, setStatus] = useState<NetStatus | null>(null);
  const [networks, setNetworks] = useState<Network[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState<Network | null>(null);
  const [passphrase, setPassphrase] = useState('');

  async function refresh() {
    setBusy('reading');
    setError(null);
    try {
      setStatus(await netStatus());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  /** Keep the swept list's `saved` flags true after a join or a forget.
   *
   * The alternative is sweeping again, which takes seconds of radio and
   * returns the same networks with one flag different. This is the one place
   * in the app where a local correction beats a re-read — everywhere else the
   * robot is the only thing that knows.
   */
  function remember(ssid: string, saved: boolean) {
    setNetworks((was) =>
      was === null ? was : was.map((n) => (n.ssid === ssid ? { ...n, saved } : n)),
    );
  }

  async function sweep() {
    setBusy('scanning');
    setError(null);
    try {
      setNetworks((await netScan()).networks);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function join(network: Network, secret: string) {
    setBusy('joining');
    setError(null);
    try {
      await netConnect(network.ssid, secret);
      setJoining(null);
      setPassphrase('');
      await refresh();
      // **The list below is as stale as the line above was.** `saved` is what
      // decides whether tapping a row joins straight away or asks for a
      // passphrase, and a sweep is the one read here that costs a radio
      // sweep — so it is corrected rather than repeated.
      remember(network.ssid, true);
    } catch (e) {
      // `BadKey` is the single most common provisioning failure and the whole
      // reason NetworkManager was chosen over netplan (§2.1) — the robot says
      // which it was, so we show it rather than "failed".
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function forget(ssid: string) {
    setBusy('forgetting');
    try {
      await netForget(ssid);
      await refresh();
      remember(ssid, false);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <h2>wifi</h2>
      {status && (
        <p className="robot">
          <strong>{status.ssid ?? EXPLAIN[status.state]}</strong>
          {status.ssid && <> — {EXPLAIN[status.state]}</>}
          <br />
          {status.ip4 ?? 'no address'}
          {status.signal !== null && ` · ${status.signal}%`}
        </p>
      )}

      {status?.ssid && (
        <button className="quiet" onClick={() => void forget(status.ssid!)} disabled={!!busy}>
          Forget {status.ssid}
        </button>
      )}

      <h2>networks</h2>
      <button onClick={sweep} disabled={!!busy}>
        {busy === 'scanning' ? 'sweeping…' : 'Scan for networks'}
      </button>

      {error && <p className="error">{error}</p>}

      <ul className="rows">
        {networks?.map((n) => (
          <li key={n.ssid}>
            <button
              className="row"
              disabled={!!busy || n.security === 'enterprise' || n.security === 'wep'}
              onClick={() => (n.saved || n.security === 'open' ? void join(n, '') : setJoining(n))}
            >
              <span className="row-main">{n.ssid}</span>
              <span className="row-sub">
                {n.signal}%
                {n.saved && ' · saved'}
                {n.security === 'open' && ' · open'}
                {/* Reported and refused rather than half-attempted: neither has
                    a flow this API can drive (proto `Security`). */}
                {n.security === 'enterprise' && ' · needs a certificate'}
                {n.security === 'wep' && ' · too old to join'}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {joining && (
        <div className="ask">
          <h2>{joining.ssid}</h2>
          <input
            type="password"
            value={passphrase}
            placeholder="passphrase"
            autoFocus
            onChange={(e) => setPassphrase(e.target.value)}
          />
          <button disabled={!!busy} onClick={() => void join(joining, passphrase)}>
            {busy === 'joining' ? 'joining…' : 'Join'}
          </button>
          <button
            className="quiet"
            onClick={() => {
              setJoining(null);
              setPassphrase('');
            }}
          >
            Cancel
          </button>
        </div>
      )}
    </>
  );
}
