/**
 * The spike's one screen.
 *
 * There is deliberately almost nothing here. `mobile-app.md` §3 is that the
 * protocol lives in Rust and the webview never parses a robot reply — so this
 * calls one command and renders what comes back. If this file ever starts
 * knowing what a JSON-RPC id is, something has gone wrong on the other side.
 *
 * §6 is why it exists at all: four questions about the transport, answered on
 * a real phone before any screen is designed. This is not one of those screens.
 */

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './App.css';

/** One step of the probe. Mirrors `robot::Step`. */
type Step = {
  name: string;
  ok: boolean;
  detail: string;
  millis: number;
};

/** A device the scan returned. Mirrors `robot::Seen`. */
type Seen = {
  address: string;
  name: string;
  rssi: number | null;
  serves_us: boolean;
  bonded: boolean;
  ipv4: string | null;
};

/** What one run learned. Mirrors `robot::Probe`. */
type Probe = {
  steps: Step[];
  seen: Seen[];
  robot: Seen | null;
  mtu: number | null;
};

export default function App() {
  const [probe, setProbe] = useState<Probe | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setRunning(true);
    setError(null);
    setProbe(null);
    try {
      setProbe(await invoke<Probe>('probe'));
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  return (
    <main>
      <h1>microduck</h1>
      <p className="sub">
        scan → connect → subscribe → hello → authenticate → system.info
      </p>

      <button onClick={run} disabled={running}>
        {running ? 'probing…' : 'Run the probe'}
      </button>

      {error && <p className="error">{error}</p>}

      {probe && (
        <>
          {probe.robot && (
            <section>
              <h2>robot</h2>
              <p className="robot">
                <strong>{probe.robot.name || '(no name)'}</strong>
                <br />
                {probe.robot.address}
                <br />
                {probe.robot.ipv4 ?? 'no address advertised'}
                {probe.robot.rssi !== null && ` · ${probe.robot.rssi} dBm`}
                {probe.robot.bonded && ' · bonded'}
              </p>
            </section>
          )}

          <section>
            <h2>
              mtu{' '}
              <span className="answer">
                {probe.mtu !== null ? probe.mtu : 'not reported'}
              </span>
            </h2>
          </section>

          <section>
            <h2>steps</h2>
            <ol className="steps">
              {probe.steps.map((s, i) => (
                <li key={i} className={s.ok ? 'ok' : 'bad'}>
                  <div className="head">
                    <span>{s.name}</span>
                    <span className="ms">{s.millis} ms</span>
                  </div>
                  <pre>{s.detail}</pre>
                </li>
              ))}
            </ol>
          </section>

          <section>
            <h2>everything the scan saw</h2>
            <ul className="seen">
              {probe.seen.map((d) => (
                <li key={d.address} className={d.serves_us ? 'ours' : ''}>
                  {d.name || '(no name)'} · {d.address}
                  {d.rssi !== null && ` · ${d.rssi} dBm`}
                  {d.serves_us && ' · serves our service'}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
