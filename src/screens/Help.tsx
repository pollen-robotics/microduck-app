/**
 * Get help: send Pollen Robotics a report of this duck — or, when this phone
 * cannot reach it, say why and what to try first.
 *
 * The person says what is wrong; the app reads the duck's own side — health,
 * services, software, wifi, vet book, policies, gamepads, recent logs — over
 * Bluetooth (`robot/report.ts`) and sends both to the microduck reports drop
 * box, which answers with a short ID. Nothing answers the report automatically
 * yet: the ID is what the person quotes when they ask for help, and what the
 * team looks the report up by.
 *
 * **A duck that cannot be reached gets one try, not twenty-five.** Every call
 * to an unreachable duck waits out a connect, a rescan and a retry — the
 * better part of two minutes — so asking it each question in turn would keep
 * the person waiting a long time for a report with nothing in it. Instead:
 * one sweep, one attempt to connect, and if that fails, what the phone saw
 * (`robot/reach.ts`) names the likely cause and its fix. Most are the
 * person's to make; the report is still one tap away, and carries what the
 * phone saw, which is often enough for the team to say why.
 *
 * **Says what is in it before it goes.** It holds the duck's name, serial,
 * wifi network and address, and logs; the line under the button says so, and
 * nothing is read or sent until the button is pressed.
 */

import { useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  knownRobots,
  lookAround,
  openKnown,
  systemInfo,
  type LinkState,
  type Remembered,
} from '../robot/api';
import { adviceFor, causeOf, type PhoneSide } from '../robot/reach';
import { buildReport, phoneOnlyReport, sendReport } from '../robot/report';
import AppVersion from './AppVersion';
import ErrorNote from './ErrorNote';
import { usePrivacyPolicy } from './PrivacyLink';
import { useBack } from '../robot/backButton';
import { withDetail } from '../robot/say';

/** What to check first: the microduck's FAQ. */
export const TROUBLESHOOTING_URL = 'https://pollen-robotics.com/microduck/faq/';
/** Pollen Robotics' community server, where the team and other owners answer. */
export const DISCORD_URL = 'https://discord.com/invite/pollen-community-519098054377340948';

type Props = {
  /** The duck this is about, by address; `null` from My ducks with none picked. */
  address: string | null;
  /** The link as the app sees it. */
  link: LinkState;
  /** Opened from the duck's own screens, where the session is already
   *  pointed at it; from My ducks it has to be pointed first. */
  inRobot: boolean;
  /** Where Done goes; without it, Done starts over. */
  onDone?: () => void;
};

type Phase =
  | { at: 'idle' }
  | { at: 'working'; step: string }
  | { at: 'stuck'; phone: PhoneSide }
  | { at: 'sent'; id: string; missing: number; reached: boolean }
  | { at: 'failed'; error: string };

/** One attempt to connect: long enough for a duck in range, which answers in
 *  a second or two, and far short of the session's own retries. */
const TRY_MS = 40_000;

export default function Help({ address, link, inRobot, onDone }: Props) {
  const [note, setNote] = useState('');
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  /** The report form, picked from the three ways to get help. */
  const [reporting, setReporting] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const privacy = usePrivacyPolicy();

  // Android's back leaves the report form for the three ways, not the page.
  useBack(reporting && phase.at !== 'working' ? () => (setReporting(false), setPhase({ at: 'idle' })) : null, 1);

  async function visit(url: string) {
    setOpening(null);
    try {
      await openUrl(url);
    } catch (e) {
      setOpening(withDetail(`Could not open the browser. It is at ${url}`, e));
    }
  }

  const step = (what: string) => setPhase({ at: 'working', step: what });

  async function send() {
    step('Starting…');
    try {
      const duck = address ? await whichDuck(address) : null;
      const name = duck?.name || 'your duck';
      const phone: PhoneSide = {
        duck: duck ? { name: duck.name, serial: duck.serial } : null,
        link,
        scan_error: null,
        seen: null,
        in_use: false,
        connect_error: null,
        cause: null,
      };
      if (inRobot && link === 'up') return await sendFull(phone);
      if (!duck) return await sendPhoneOnly(phone);

      step(`Looking for ${name}…`);
      let at: string | null = null;
      try {
        const nearby = await lookAround();
        const sighting = nearby.known.find((s) => sameDuck(s.robot, duck));
        phone.in_use = sighting?.in_use ?? false;
        const seen = sighting?.seen ?? null;
        if (seen) {
          at = seen.address;
          phone.seen = {
            rssi: seen.rssi,
            serves_us: seen.serves_us,
            bonded: seen.bonded,
            connected: seen.connected,
            on_wifi: seen.ipv4 !== null,
          };
        }
      } catch (e) {
        phone.scan_error = String(e);
      }

      if (at !== null) {
        step(`Connecting to ${name}…`);
        try {
          const reach = inRobot
            ? systemInfo()
            : openKnown(at, duck.serial).then(() => systemInfo());
          await within(reach, TRY_MS, `${name} did not answer within ${TRY_MS / 1000} s`);
          return await sendFull(phone);
        } catch (e) {
          phone.connect_error = e instanceof Error ? e.message : String(e);
        }
      }
      phone.cause = causeOf(phone);
      setPhase({ at: 'stuck', phone });
    } catch (e) {
      setPhase({ at: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  }

  async function sendFull(phone: PhoneSide) {
    const report = await buildReport(note, phone, step);
    step('Sending…');
    const id = await sendReport(report);
    setPhase({ at: 'sent', id, missing: Object.keys(report.errors).length, reached: true });
  }

  async function sendPhoneOnly(phone: PhoneSide) {
    try {
      step('Sending…');
      const id = await sendReport(await phoneOnlyReport(note, phone));
      setPhase({ at: 'sent', id, missing: 0, reached: false });
    } catch (e) {
      setPhase({ at: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  }

  if (phase.at === 'sent')
    return (
      <div className="help">
        <h1>Report sent</h1>
        <p className="sub">Quote this when you ask Pollen Robotics for help:</p>
        <p className="help-id">{phase.id}</p>
        {!phase.reached && (
          <p className="help-small">
            It holds what you wrote and what this phone saw. Your duck could not be reached, so
            nothing from the duck itself is in it.
          </p>
        )}
        {phase.missing > 0 && (
          <p className="help-small">
            The duck could not answer {phase.missing} of the questions; that is in the report too.
          </p>
        )}
        <button
          className="secondary"
          onClick={() => (onDone ? onDone() : (setPhase({ at: 'idle' }), setReporting(false)))}
        >
          Done
        </button>
      </div>
    );

  if (phase.at === 'stuck') {
    const name = phase.phone.duck?.name || 'Your duck';
    const advice = adviceFor(phase.phone.cause ?? 'unknown', name);
    return (
      <div className="help">
        <h1>{advice.title}</h1>
        <p className="sub">Try this first:</p>
        <ol className="help-steps">
          {advice.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <button className="primary" onClick={() => void send()}>
          Try again
        </button>
        <button className="secondary" onClick={() => void sendPhoneOnly(phase.phone)}>
          Send a report anyway
        </button>
        <p className="help-small">
          The report holds what you wrote and what this phone saw: whether it found your duck,
          how strong its signal was, and what went wrong connecting.
        </p>
      </div>
    );
  }

  const busy = phase.at === 'working';

  if (!reporting)
    return (
      <div className="help">
        <h1>Get help</h1>
        <p className="sub">Something not right? Start with the troubleshooting guide.</p>
        <div className="help-ways">
          <button className="row profile-settings" onClick={() => void visit(TROUBLESHOOTING_URL)}>
            <span className="row-main">Troubleshooting</span>
            <span className="row-sub">the usual problems, and how to fix them</span>
            <span className="chev" aria-hidden>
              ↗
            </span>
          </button>
          <button className="row profile-settings" onClick={() => void visit(DISCORD_URL)}>
            <span className="row-main">Ask on Discord</span>
            <span className="row-sub">the Pollen Robotics team and other duck owners</span>
            <span className="chev" aria-hidden>
              ↗
            </span>
          </button>
          <button className="row profile-settings" onClick={() => setReporting(true)}>
            <span className="row-main">Send a report</span>
            <span className="row-sub">what you see, and what your duck says about itself</span>
            <span className="chev" aria-hidden>
              ›
            </span>
          </button>
        </div>
        {opening && <ErrorNote text={opening} />}
        <AppVersion />
      </div>
    );

  return (
    <div className="help">
      <h1>Send a report</h1>
      <p className="sub">
        Something not right? Send Pollen Robotics a report: what you see, and what your duck says
        about itself.
      </p>

      <label className="help-label" htmlFor="help-note">
        What is it doing wrong?
      </label>
      <textarea
        id="help-note"
        className="help-note"
        rows={3}
        maxLength={1000}
        value={note}
        placeholder="“It falls to the left when it walks”"
        onChange={(e) => setNote(e.target.value)}
        disabled={busy}
      />

      <button className="primary" disabled={busy} onClick={() => void send()}>
        {busy ? phase.step : 'Send a report'}
      </button>
      {phase.at === 'failed' && <ErrorNote text={phase.error} />}

      <p className="help-small">
        The report holds your duck’s name and serial, its health, its vet book, its policies and
        gamepads, its wifi network and address, and its recent logs. It does not hold your Hugging
        Face account. Only the Pollen Robotics team can read it. See our{' '}
        <button className="inline-link" onClick={privacy.open}>
          privacy policy
        </button>
        .
      </p>
      {privacy.error && <ErrorNote text={privacy.error} />}
    </div>
  );
}

/** The duck this phone knows at `address`, with its serial. */
async function whichDuck(address: string): Promise<Remembered | null> {
  const known = await knownRobots();
  return known.find((r) => r.address === address) ?? null;
}

/** By serial when both have one, as `look_around` matches; else by address. */
function sameDuck(a: Remembered, b: Remembered) {
  return a.serial && b.serial ? a.serial === b.serial : a.address === b.address;
}

/** `promise`, or a rejection saying `why` after `ms`. The call itself keeps
 *  going underneath; nothing after this asks the duck anything. */
function within<T>(promise: Promise<T>, ms: number, why: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(why)), ms)),
  ]);
}
