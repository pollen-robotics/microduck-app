/**
 * The setup questions that are also asked again later, from a duck's settings:
 * its wifi, its name, its colour. Same step either way, so a robot set up
 * without wifi is put on it by the screen it would have seen on the first day.
 *
 * **The wifi logic is a hook** (`useWifi`), so the setup flow can draw it its
 * own way and still join exactly the same.
 */

import { useEffect, useState } from 'react';
import {
  netConnect,
  netScan,
  netStatus,
  setName,
  type Joining,
  type NetStatus,
  type Network,
} from '../robot/api';
import { settle } from '../robot/settle';
import { wifiQrOf } from '../robot/wifiQr';
import ErrorNote from './ErrorNote';
import Scanner from './Scanner';
import { NAME_MAX, NAME_RULE, cleanName, isGoodName } from '../robot/naming';
import { HEADS } from './DuckMark';
import {
  COLOURS,
  COLOUR_WORDS,
  duckColour,
  type DuckColour,
  type DuckKey,
} from '../robot/colours';
import { duckPattern } from '../robot/looks';
import { saveLooks } from '../robot/syncLooks';

/** Where a step is shown. **`wizard`**: one of the set-up questions, with a
 *  way past it. **`settings`**: changing it later, from the robot's settings,
 *  where leaving is the back button and finishing says so. Same step either
 *  way, so a robot set up without wifi is put on it by the screen it would
 *  have seen on the first day. */
export type StepMode = 'wizard' | 'settings';

/** The robot's wifi: what it is on, the networks it can see, and joining one. */
export function useWifi() {
  const [status, setStatus] = useState<NetStatus | null>(null);
  const [networks, setNetworks] = useState<Network[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [joining, setJoining] = useState<Network | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  /** How far the join in flight has got, as the robot reports it. */
  const [progress, setProgress] = useState<Joining | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function sweep() {
    setBusy('sweeping');
    setError(null);
    try {
      setNetworks((await netScan()).networks);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const now = await netStatus();
        setStatus(now);
        if (!now.ip4) {
          setChoosing(true);
          await sweep();
        }
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  async function join(network: Network, secret: string) {
    setBusy('joining');
    setError(null);
    setProgress(null);
    // **`net.connect` answers once, at the end — up to 55 s later.** While it
    // runs, `net.status` says which step the join is on, and the robot answers
    // it at once (the two are on different lanes in `btd`). So it is read
    // alongside, and the screen says what is happening instead of spinning:
    // above all "the router refused the password", seconds before the call
    // itself gives up with `bad_key`. A robot older than v57 reports no
    // `joining`, and keeps the plain "Joining…".
    let joined = false;
    const follow = (async () => {
      while (!joined) {
        try {
          const now = await netStatus();
          if (!joined) setProgress(now.joining ?? null);
        } catch {
          // A missed read is not the join failing; the call itself says that.
        }
        await new Promise((wake) => setTimeout(wake, 800));
      }
    })();
    try {
      await netConnect(network.ssid, secret).finally(() => {
        joined = true;
        setProgress(null);
      });
      // Joined is not the same as reachable: wait for the address, which is
      // what everything after this needs.
      await settle(
        netStatus,
        (now) => {
          setStatus(now);
          return !!now.ip4;
        },
        { tries: 15, gap: 1000 },
      );
      setJoining(null);
      setPassphrase('');
      setChoosing(false);
    } catch (e) {
      // `BadKey` is the most common failure there is here, and the robot says
      // so in words.
      setError(String(e));
    } finally {
      joined = true;
      await follow;
      setProgress(null);
      setBusy(null);
    }
  }

  /** Join the network a Wi-Fi QR code names, with its password: nothing to
   *  pick, nothing to type. */
  function joinFromQr(text: string) {
    const qr = wifiQrOf(text);
    if (!qr) return;
    if (qr.security === 'WEP') {
      setError(`${qr.ssid} uses WEP, which the duck does not support.`);
      return;
    }
    const open = qr.security === 'NOPASS' || qr.password === '';
    setJoining(null);
    setPassphrase('');
    void join(
      { ssid: qr.ssid, signal: 0, security: open ? 'open' : 'wpa_psk', saved: false },
      open ? '' : qr.password,
    );
  }

  const online = !!status?.ip4 && !choosing;

  return {
    status,
    networks,
    choosing,
    setChoosing,
    joining,
    setJoining,
    passphrase,
    setPassphrase,
    busy,
    progress,
    error,
    setError,
    online,
    sweep,
    join,
    joinFromQr,
  };
}

export function WifiStep({
  onDone,
  mode = 'wizard',
}: {
  onDone: () => void;
  mode?: StepMode;
}) {
  const {
    status,
    networks,
    choosing,
    setChoosing,
    joining,
    setJoining,
    passphrase,
    setPassphrase,
    busy,
    progress,
    error,
    setError,
    online,
    sweep,
    join,
    joinFromQr,
  } = useWifi();
  const [scanning, setScanning] = useState(false);

  return (
    <>
      <h1>Connect it to wifi</h1>
      <p className="sub">
        So it can get updates and new moves, and you can drive it with video.
      </p>

      {online && status && (
        <div className="duck-card here static">
          <span className="duck-card-text">
            <span className="row-main">{status.ssid}</span>
            <span className="row-sub">
              <span className="dot here" />
              connected
            </span>
          </span>
        </div>
      )}

      {choosing && !joining && (
        <>
          {busy === 'sweeping' && <p className="pulse">Looking for networks…</p>}
          <ul className="rows">
            {networks?.map((n) => {
              const unsupported = n.security === 'enterprise' || n.security === 'wep';
              return (
                <li key={n.ssid}>
                  <button
                    className="row"
                    disabled={!!busy || unsupported}
                    onClick={() =>
                      n.saved || n.security === 'open' ? void join(n, '') : setJoining(n)
                    }
                  >
                    <span className="row-main">{n.ssid}</span>
                    <span className="row-sub">
                      {bars(n.signal)}
                      {n.saved && ' · saved'}
                      {n.security === 'open' && ' · open'}
                      {unsupported && ' · not supported'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <button className="primary" onClick={() => setScanning(true)} disabled={!!busy}>
            Scan a Wi-Fi QR code
          </button>
          {networks && (
            <button className="quiet" onClick={() => void sweep()} disabled={!!busy}>
              Look again
            </button>
          )}
        </>
      )}
      {busy === 'joining' && !joining && <JoinProgress joining={progress} />}
      {scanning && (
        <Scanner
          kind="wifi"
          onCode={(text) => {
            setScanning(false);
            joinFromQr(text);
          }}
          onClose={() => setScanning(false)}
        />
      )}

      {joining && (
        <div className="ask">
          <p className="row-main">Password for {joining.ssid}</p>
          <input
            type="password"
            value={passphrase}
            autoFocus
            autoComplete="off"
            onChange={(e) => setPassphrase(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void join(joining, passphrase)}
          />
          <button
            className="primary"
            disabled={!!busy || passphrase.length === 0}
            onClick={() => void join(joining, passphrase)}
          >
            {busy === 'joining' ? 'Joining…' : 'Join'}
          </button>
          {busy === 'joining' && <JoinProgress joining={progress} />}
          <button
            className="quiet"
            onClick={() => {
              setJoining(null);
              setPassphrase('');
              setError(null);
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {busy === 'joining' && !joining && <JoinProgress joining={progress} />}
      {error && <ErrorNote text={error} />}

      {online ? (
        <>
          <button className="primary" onClick={onDone}>
            {mode === 'wizard' ? 'Continue' : 'Done'}
          </button>
          <button
            className="quiet"
            onClick={() => {
              setChoosing(true);
              if (!networks) void sweep();
            }}
          >
            Use another network
          </button>
        </>
      ) : (
        !joining &&
        mode === 'wizard' && (
          <button className="quiet" onClick={onDone}>
            Skip for now
          </button>
        )
      )}
    </>
  );
}

/** What a join step means to somebody holding the phone. */
const STEP: Record<Joining['step'], (ssid: string) => string> = {
  scanning: (ssid) => `Looking for ${ssid}…`,
  associating: () => 'Reaching the router…',
  authenticating: () => 'Checking the password…',
  key_rejected: () => 'The router refused the password.',
  addressing: () => 'Joined — getting an address…',
};

/** The join in flight: the step in words, and how much of the robot's own
 *  time limit has gone. Plain "Joining…" when the robot does not say. */
export function JoinProgress({ joining }: { joining: Joining | null }) {
  if (!joining) return <p className="pulse">Joining…</p>;
  const refused = joining.step === 'key_rejected';
  const share = joining.timeout_seconds > 0 ? joining.elapsed_seconds / joining.timeout_seconds : 0;
  return (
    <div className="join-progress">
      <p className={refused ? 'error' : 'pulse'}>{STEP[joining.step](joining.ssid)}</p>
      {!refused && (
        <span className="gauge" aria-hidden>
          <span style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} />
        </span>
      )}
    </div>
  );
}

/** Signal as something a person reads at a glance. */
export function bars(signal: number): string {
  if (signal >= 70) return 'strong signal';
  if (signal >= 40) return 'good signal';
  return 'weak signal';
}


// ── 4. name ──────────────────────────────────────────────────────────────────

export function NameStep({
  current,
  onDone,
  mode = 'wizard',
}: {
  current: string;
  onDone: (name: string) => void;
  mode?: StepMode;
}) {
  const [naming, setNaming] = useState(current.startsWith('duck-') ? '' : current);
  const [dropped, setDropped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    const wanted = naming.trim();
    if (!wanted || wanted === current) return onDone(current);
    if (!isGoodName(wanted)) return setDropped(true);
    setBusy(true);
    setError(null);
    try {
      // The robot stores a trimmed version and says so; that is the name.
      onDone((await setName(wanted)).name);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Give it a name</h1>
      <p className="sub">
        It is how you will find it in My ducks.
        {mode === 'wizard' && ' You can change it later, in its settings.'}
      </p>
      <input
        value={naming}
        maxLength={NAME_MAX}
        placeholder={current}
        autoFocus
        autoCapitalize="words"
        autoCorrect="off"
        spellCheck={false}
        onChange={(e) => {
          const cleaned = cleanName(e.target.value);
          setNaming(cleaned.name);
          setDropped(cleaned.dropped);
        }}
        onKeyDown={(e) => e.key === 'Enter' && void save()}
      />
      <p className={dropped ? 'sub error' : 'sub'}>{NAME_RULE}</p>
      {error && <ErrorNote text={error} />}
      <button className="primary" disabled={busy} onClick={() => void save()}>
        {busy
          ? 'Saving…'
          : !naming.trim()
            ? `Keep "${current}"`
            : mode === 'wizard'
              ? 'Continue'
              : 'Save'}
      </button>
    </>
  );
}

// ── 5. colour ────────────────────────────────────────────────────────────────

/** Which shell it has, so the app draws the duck in its own colour. Kept on
 *  this phone only (`robot/colours.ts`): nothing is sent to the robot. */
export function ColourStep({
  duck,
  name,
  onDone,
  mode = 'wizard',
}: {
  duck: DuckKey;
  name: string;
  onDone: (colour: DuckColour) => void;
  mode?: StepMode;
}) {
  const [picked, setPicked] = useState<DuckColour | null>(() => duckColour(duck));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await saveLooks(duck, picked, duckPattern(duck));
      onDone(picked);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>What colour is it?</h1>
      <p className="sub">
        So {name || 'it'} looks like itself in the app.
        {mode === 'wizard' && ' You can change it later, in its settings.'}
      </p>
      <ul className="colour-picks" role="radiogroup" aria-label="Its colour">
        {COLOURS.map((colour) => (
          <li key={colour}>
            <button
              role="radio"
              aria-checked={picked === colour}
              className={picked === colour ? 'pick picked' : 'pick'}
              onClick={() => setPicked(colour)}
            >
              <img src={HEADS[colour]} alt="" draggable={false} />
              <span>{COLOUR_WORDS[colour]}</span>
            </button>
          </li>
        ))}
      </ul>
      {error && <ErrorNote text={error} />}
      <button className="primary" disabled={!picked || busy} onClick={() => void save()}>
        {busy ? 'Saving…' : mode === 'wizard' ? 'Continue' : 'Save'}
      </button>
    </>
  );
}
