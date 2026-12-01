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
 * duck is signed in), the wifi MAC and the IPv6 address. The SSID and IPv4 stay,
 * because "it will not join the wifi" is one of the problems this is for.
 *
 * The drop box's README and `examples/sample-report.json` describe the shape;
 * bump `version` if a field changes meaning.
 */

import { getVersion } from '@tauri-apps/api/app';
import {
  accountStatus,
  netStatus,
  osStatus,
  robotGreeting,
  robotHealth,
  robotVetbook,
  systemInfo,
  systemLogs,
  systemServices,
} from './api';
import { MOCK } from '../devmock';

/** The drop box. Public, so the app holds no token; it writes to a private
 *  dataset with its own. */
export const REPORTS_URL = 'https://pollen-robotics-microduck-reports.hf.space/report';

/** Per unit. Enough to see a restart loop, and far under the drop box's
 *  512 KB limit even with every readable unit in. */
const LOG_LINES = 200;

export type DuckReport = {
  kind: 'microduck-report';
  version: 1;
  source: 'app';
  created_at: string;
  client: { version: string | null; platform: string };
  /** What the person typed, if anything. */
  user_note: string;
  robot: Record<string, unknown>;
  logs: Record<string, { lines: string[]; truncated: boolean }>;
  /** Call → the sentence it failed with. */
  errors: Record<string, string>;
};

/** Builds the report, saying what it is reading as it goes. */
export async function buildReport(
  userNote: string,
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

  // robotd always; then any service that is not simply running, since a unit
  // stuck restarting is usually the story.
  const units = new Set(['robotd']);
  for (const s of services ?? []) if (s.state !== 'active' && s.state !== 'absent') units.add(s.unit);
  const logs: DuckReport['logs'] = {};
  for (const unit of units) {
    onStep(`Reading the ${unit} log…`);
    try {
      const got = await systemLogs(unit, LOG_LINES, 0);
      logs[got.unit] = { lines: got.lines, truncated: got.truncated };
    } catch (e) {
      errors[`logs:${unit}`] = String(e);
    }
  }

  let version: string | null = null;
  try {
    version = await getVersion();
  } catch {
    version = null;
  }

  return {
    kind: 'microduck-report',
    version: 1,
    source: 'app',
    created_at: new Date().toISOString(),
    client: { version, platform: navigator.userAgent },
    user_note: userNote.trim(),
    robot,
    logs,
    errors,
  };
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
