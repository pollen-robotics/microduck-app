/**
 * A duck report: what the robot says about itself, in one JSON object, sent
 * with the person's own words to the microduck reports drop box (a Hugging
 * Face Space that stores it in a private dataset and answers with a short ID
 * to quote). `duckctl report` sends the same shape from a laptop.
 *
 * **Assembled here from calls that already exist**, one at a time — one
 * characteristic, one write lock. A call that fails is written down under
 * `errors` rather than failing the report: a duck that cannot answer half of
 * these is exactly the duck somebody wants help with.
 *
 * **What is left out on purpose**: the Hugging Face username (only whether the
 * duck is signed in), the wifi MAC and the IPv6 address, and each gamepad's
 * MAC. The SSID and IPv4 stay,
 * because "it will not join the wifi" is one of the problems this is for.
 *
 * The drop box's README and `examples/sample-report.json` describe the shape;
 * bump `version` if a field changes meaning.
 *
 * **What is in here is declared in three places**: the privacy manifest
 * (`src-tauri/PrivacyInfo.xcprivacy`), the App Privacy label in App Store
 * Connect, and section XI of Pollen's data protection charter. A field that
 * adds a new kind of data changes all three.
 */

import { getVersion } from '@tauri-apps/api/app';
import {
  accountStatus,
  netStatus,
  osStatus,
  padStatus,
  robotGreeting,
  robotHealth,
  robotMode,
  robotPolicies,
  robotVetbook,
  systemInfo,
  systemLogs,
  systemServices,
} from './api';
import { MOCK } from '../devmock';
import type { PhoneSide } from './reach';

/** The drop box. Public, so the app holds no token; it writes to a private
 *  dataset with its own. */
export const REPORTS_URL = 'https://pollen-robotics-microduck-reports.hf.space/report';

/** Per unit: `robotd` and anything not simply running get the long tail,
 *  enough to see a restart loop; a daemon that is running gets the short one.
 *  The robot also caps each answer at 48 KB, so even every unit at its cap
 *  stays under the drop box's 1 MB. */
const LOG_LINES = 200;
const QUIET_LOG_LINES = 100;

export type DuckReport = {
  kind: 'microduck-report';
  version: 1;
  source: 'app';
  created_at: string;
  client: { version: string | null; platform: string };
  /** What the person typed, if anything. */
  user_note: string;
  robot: Record<string, unknown>;
  /** Unit → its journal since this boot. */
  logs: Record<string, { lines: string[]; truncated: boolean }>;
  /** `robotd` in the boot before this one: what it said before a crash, a
   *  brown-out or a reboot, which this boot's log starts after. */
  logs_previous_boot: Record<string, { lines: string[]; truncated: boolean }>;
  /** Call → the sentence it failed with. */
  errors: Record<string, string>;
  /** What this phone saw of the duck: the whole report when it could not be
   *  reached, and the context for one that could. */
  phone: PhoneSide;
};

/** Builds the report, saying what it is reading as it goes. */
export async function buildReport(
  userNote: string,
  phone: PhoneSide,
  onStep: (what: string) => void = () => {},
): Promise<DuckReport> {
  const robot: Record<string, unknown> = {};
  const errors: Record<string, string> = {};

  async function read<T>(key: string, what: string, call: () => Promise<T>): Promise<T | null> {
    onStep(what);
    try {
      const value = await call();
      robot[key] = value;
      return value;
    } catch (e) {
      errors[key] = String(e);
      return null;
    }
  }

  await read('greeting', 'Saying hello…', robotGreeting);
  await read('system_info', 'Asking its name…', systemInfo);
  await read('health', 'Reading its health…', robotHealth);
  const services = await read('services', 'Checking its services…', systemServices);
  await read('os_status', 'Checking its software…', osStatus);
  const net = await read('net_status', 'Checking its wifi…', netStatus);
  if (net) robot.net_status = { ...net, mac: undefined, ip6: undefined };
  const account = await read('account', 'Checking its account…', accountStatus);
  if (account)
    robot.account = {
      signed_in: account.account !== null,
      signing_in: account.login !== null,
      last_error: account.last_error,
    };
  await read('vetbook', 'Opening the vet book…', robotVetbook);
  // "It walks wrong" starts here: which policy is in each slot, whether a load
  // failed, and walk or roller.
  await read('policies', 'Checking its policies…', robotPolicies);
  await read('mode', 'Checking its mode…', robotMode);
  const pads = await read('pads', 'Checking its gamepads…', padStatus);
  // A gamepad's address identifies it as well as the wifi one does; its name
  // and state are what a pad problem needs.
  if (pads) robot.pads = { ...pads, pads: pads.pads.map((p) => ({ ...p, mac: undefined })) };

  const logs: DuckReport['logs'] = {};
  const logs_previous_boot: DuckReport['logs'] = {};
  async function readLog(unit: string, lines: number, boot: number, into: DuckReport['logs']) {
    const key = boot === 0 ? `logs:${unit}` : `logs_previous_boot:${unit}`;
    try {
      const got = await systemLogs(unit, lines, boot);
      into[got.unit] = { lines: got.lines, truncated: got.truncated };
    } catch (e) {
      errors[key] = String(e);
    }
  }
  for (const [unit, lines] of logPlan(services)) {
    onStep(`Reading the ${unit} log…`);
    await readLog(unit, lines, 0, logs);
  }
  onStep('Reading the log from before its last restart…');
  await readLog('robotd', LOG_LINES, -1, logs_previous_boot);

  return {
    ...(await envelope(userNote, phone)),
    robot,
    logs,
    logs_previous_boot,
    errors,
  };
}

/** The report of a duck this phone could not reach: the person's words and
 *  what the phone saw, which is often enough to say why. Nothing is asked of
 *  the duck, so it goes at once. */
export async function phoneOnlyReport(userNote: string, phone: PhoneSide): Promise<DuckReport> {
  return {
    ...(await envelope(userNote, phone)),
    robot: {},
    logs: {},
    logs_previous_boot: {},
    errors: { robot: phone.connect_error ?? phone.scan_error ?? 'not reached' },
  };
}

async function envelope(userNote: string, phone: PhoneSide) {
  let version: string | null = null;
  try {
    version = await getVersion();
  } catch {
    version = null;
  }
  return {
    kind: 'microduck-report' as const,
    version: 1 as const,
    source: 'app' as const,
    created_at: new Date().toISOString(),
    client: { version, platform: navigator.userAgent },
    user_note: userNote.trim(),
    phone,
  };
}

/** Which logs, and how much of each: `robotd` first, then every installed
 *  daemon — the long tail for one not simply running, since a unit stuck
 *  restarting is usually the story, and the short one for the rest, since a
 *  daemon can run and still be the problem (a gamepad that will not drive is
 *  `padd`, up and unhappy). Absent units are not installed: no log to ask for. */
export function logPlan(services: { unit: string; state: string }[] | null): [string, number][] {
  const plan = new Map<string, number>([['robotd', LOG_LINES]]);
  for (const s of services ?? []) {
    // The duck says `robotd.service`; `robotd` above is the same unit, read once.
    const unit = s.unit.replace(/\.service$/, '');
    if (s.state === 'absent' || plan.has(unit)) continue;
    plan.set(unit, s.state === 'active' ? QUIET_LOG_LINES : LOG_LINES);
  }
  return [...plan];
}

/** Sends it; resolves to the ID the drop box gave it (`MD-7K3Q9X`), or throws
 *  a sentence worth showing. */
export async function sendReport(report: DuckReport): Promise<string> {
  // The pretend duck's report is not one the team should have to read.
  if (MOCK !== null) return 'MD-M0CK00';
  let response: Response;
  try {
    response = await fetch(REPORTS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(report),
    });
  } catch (e) {
    throw new Error(`The report could not be sent: is this phone online? (${String(e)})`);
  }
  let body: { id?: string; error?: string } = {};
  try {
    body = await response.json();
  } catch {
    // A Space that is waking up answers with a page, not JSON.
  }
  if (response.ok && body.id) return body.id;
  throw new Error(body.error ?? `The report could not be sent (HTTP ${response.status}). Try again in a minute.`);
}
