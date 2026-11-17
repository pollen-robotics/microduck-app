/**
 * The gamepad: which one this duck knows, and pairing a new one.
 *
 * **The pad is paired to the robot, not to the phone.** `padd` on the board
 * reads it and drives; the phone only asks the robot (`pad.*`, answered by
 * `configd`) which pads it is bonded to, and to take the one in pairing mode
 * now. So this screen works the same whichever phone is holding it, and a pad
 * paired here keeps working with the phone switched off.
 *
 * **Pairing is one call that waits.** The robot scans for 30 s and takes the
 * only gamepad it finds in pairing mode, so the instructions come before the
 * button, not after: by the time somebody presses it the pad should already be
 * flashing. A refusal — nothing found, two pads at once — is an answer the
 * robot gives, and each one is said here as what to do next.
 */

import { useEffect, useRef, useState } from "react";
import {
  padBatteryLow,
  padBatteryWords,
  padForget,
  padPair,
  padStatus,
  type Pad,
  type PadPairFailure,
  type PadStatus,
  type UnitState,
} from "../robot/api";
import ErrorNote from "./ErrorNote";

/** How often to re-read the pads, so switching one on shows up. */
const POLL_MS = 4000;

/** What to do next, for each way pairing can be refused. */
const FAILURE: Record<PadPairFailure, string> = {
  not_found:
    "No gamepad in pairing mode turned up. Hold the pairing button until the light flashes fast, then try again.",
  ambiguous:
    "More than one gamepad is in pairing mode nearby, so the duck would not guess. Switch the others off and try again.",
  timeout:
    "The gamepad was found but did not finish pairing in time. Try again, close to the duck.",
  no_adapter:
    "The duck’s Bluetooth is not ready yet — it takes about a minute after switching on. Try again shortly.",
  rejected:
    "The gamepad refused to pair. Switch it off and on, then try again.",
  other: "Pairing did not work.",
};

/** Why the pad would not drive even when connected, or null when it would. */
function driverProblem(state: UnitState): string | null {
  switch (state) {
    case "active":
    case "unknown":
      return null;
    case "restarting":
      return "The gamepad service is restarting.";
    case "failed":
      return "The gamepad service has stopped working on this duck, so a gamepad will not drive it.";
    case "inactive":
      return "The gamepad service is switched off on this duck, so a gamepad will not drive it.";
    case "absent":
      return "This duck’s software has no gamepad service.";
  }
}

function label(pad: Pad): string {
  return pad.name || pad.mac;
}

export default function Gamepad() {
  const [status, setStatus] = useState<PadStatus | null>(null);
  const [pairing, setPairing] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(
    null,
  );
  const [forgetting, setForgetting] = useState<string | null>(null);
  /** The pads an `ambiguous` refusal listed, to choose between. */
  const [choices, setChoices] = useState<Pad[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** No polling while pairing: the robot is busy scanning for 30 s, and the
   *  answer to the pairing call is the news anyway. */
  const busy = useRef(false);

  async function read() {
    try {
      setStatus(await padStatus());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    void read();
    const timer = setInterval(() => {
      if (!busy.current) void read();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  /** Pair whichever pad is in pairing mode, or — after the robot named
   *  several — the one picked from them. */
  async function pair(mac?: string) {
    busy.current = true;
    setPairing(true);
    setOutcome(null);
    setError(null);
    setChoices([]);
    try {
      const result = await padPair(mac);
      if (result.outcome === "paired") {
        setOutcome({ ok: true, text: `Paired with ${label(result.pad)}.` });
      } else if (
        result.reason === "ambiguous" &&
        (result.candidates?.length ?? 0) > 0
      ) {
        // The choice is the answer: no failure card above it.
        setChoices(result.candidates!);
      } else {
        setOutcome({
          ok: false,
          text: FAILURE[result.reason] ?? FAILURE.other,
        });
      }
      await read();
    } catch (e) {
      setError(String(e));
    } finally {
      busy.current = false;
      setPairing(false);
    }
  }

  async function forget(mac: string) {
    setError(null);
    try {
      await padForget(mac);
      setForgetting(null);
      setOutcome(null);
      await read();
    } catch (e) {
      setError(String(e));
    }
  }

  const pads = status?.pads ?? [];
  const connected = pads.find((p) => p.connected) ?? null;
  const problem = status ? driverProblem(status.driver) : null;

  return (
    <div className="software gamepad">
      <h1>Gamepad</h1>

      {!status ? (
        <section className="card-block">
          <span className="stat-sub">
            {error ? "Could not read the gamepads." : "Reading…"}
          </span>
        </section>
      ) : connected ? (
        <section className="card-block uptodate">
          <span className="verdict">✓ Connected</span>
          <span className="slot-name">{label(connected)}</span>
          {connected.battery && (
            <span
              className={`pad-battery ${padBatteryLow(connected.battery) ? "low" : ""}`}
            >
              {padBatteryWords(connected.battery)}
              {padBatteryLow(connected.battery) && !connected.battery.charging
                ? " — charge it soon"
                : ""}
            </span>
          )}
          <span className="stat-sub">
            Press Start on the gamepad to stand up and walk.
          </span>
        </section>
      ) : pads.length > 0 ? (
        <section className="card-block">
          <span className="stat-label">Paired, not connected</span>
          <span className="stat-sub">
            Switch the gamepad on and it connects by itself — this can take a
            few seconds.
          </span>
        </section>
      ) : (
        <section className="card-block">
          <span className="stat-label">No gamepad yet</span>
          <span className="stat-sub">
            Pair one below to drive the duck without the phone.
          </span>
        </section>
      )}

      {problem && <ErrorNote text={problem} />}

      <section className="card-block accent">
        <span className="stat-label">Pair a gamepad</span>
        <span className="stat-sub">
          Put the gamepad in pairing mode first: on an Xbox controller, switch
          it on, then hold the small pairing button on top until the Xbox light
          flashes fast. Keep it close to the duck.
        </span>
        <button
          className="primary"
          onClick={() => void pair()}
          disabled={pairing || !status}
        >
          {pairing
            ? "Looking for it… (up to 30 s)"
            : "Pair the flashing gamepad"}
        </button>
      </section>

      {choices.length > 0 && (
        <section className="card-block">
          <span className="row-main">
            Several gamepads are in pairing mode. Which one is yours?
          </span>
          <span className="stat-sub">
            Keep it flashing — tap it and the duck pairs that one only.
          </span>
          <ul className="rows">
            {choices.map((pad) => (
              <li key={pad.mac}>
                <button
                  className="row"
                  onClick={() => void pair(pad.mac)}
                  disabled={pairing}
                >
                  <span className="row-main">
                    {pad.name || "Unnamed gamepad"}
                  </span>
                  <span className="row-sub">{pad.mac}</span>
                </button>
              </li>
            ))}
          </ul>
          <button className="quiet" onClick={() => setChoices([])}>
            Cancel
          </button>
        </section>
      )}

      {outcome && (
        <section className={`card-block ${outcome.ok ? "uptodate" : ""}`}>
          <span className={outcome.ok ? "verdict" : "row-main"}>
            {outcome.ok ? `✓ ${outcome.text}` : outcome.text}
          </span>
        </section>
      )}

      {error && status && <ErrorNote text={error} />}

      {pads.length > 0 && (
        <>
          <h2>Known to this duck</h2>
          <ul className="rows">
            {pads.map((pad) => (
              <li key={pad.mac}>
                {forgetting === pad.mac ? (
                  <div className="ask">
                    <p className="row-main">Forget {label(pad)}?</p>
                    <p className="row-sub">
                      It stops connecting to this duck, and has to be paired
                      again to drive it.
                    </p>
                    <button onClick={() => void forget(pad.mac)}>
                      Forget it
                    </button>
                    <button
                      className="quiet"
                      onClick={() => setForgetting(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="pad-row">
                    <div>
                      <p className="row-main">{label(pad)}</p>
                      <p className="row-sub">
                        {pad.connected
                          ? "connected"
                          : pad.trusted
                            ? "paired · connects when switched on"
                            : "paired, but will not reconnect by itself — pair it again"}
                      </p>
                    </div>
                    <button
                      className="quiet"
                      onClick={() => setForgetting(pad.mac)}
                    >
                      Forget
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
