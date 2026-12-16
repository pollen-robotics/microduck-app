// What the stores have, written where the app reads it (`src/robot/appUpdate.ts`).
//
//   node scripts/app-release.mjs             say what would change
//   node scripts/app-release.mjs --publish   and write it (needs HF_TOKEN)
//
// **The public listings, not the stores' own APIs**: what matters is what
// somebody can install, and an API also knows builds still in review. It also
// needs no key. Apple's lookup is a documented API. Google has none, so the
// version is read out of the Play page, which can change under us: then this
// fails, loudly, and the file keeps what it said before.
//
// Run by `.github/workflows/app-release.yml`.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO = 'pollen-robotics/microduck-app-release';
const FILE = 'latest.json';
const BUNDLE = 'com.pollen-robotics.microduck';
/** Android has no hyphens in a package name; Tauri makes them underscores. */
const PACKAGE = 'com.pollen_robotics.microduck';
const PLAY_URL = `https://play.google.com/store/apps/details?id=${PACKAGE}`;

const VERSION = /^\d+\.\d+\.\d+$/;

/** From Apple's lookup. The link has no country in it, so each phone opens
 *  its own store. */
export function iosFrom(answer) {
  const app = answer?.results?.find((r) => r.bundleId === BUNDLE);
  if (!app) throw new Error('the App Store does not list the app');
  if (!VERSION.test(app.version) || !Number.isInteger(app.trackId))
    throw new Error(`the App Store's answer makes no sense: ${app.version}, ${app.trackId}`);
  return { latest: app.version, url: `https://apps.apple.com/app/id${app.trackId}` };
}

/** From the Play page: the version sits in its data as `[[["0.11.0"]]`. Two
 *  different ones, or none, is a page this no longer understands. */
export function androidFrom(html) {
  const found = new Set([...html.matchAll(/\[\[\["(\d+\.\d+\.\d+)"\]\]/g)].map((m) => m[1]));
  if (found.size !== 1) throw new Error(`expected one version on the Play page, found ${found.size}`);
  return { latest: [...found][0], url: PLAY_URL };
}

function isOlder(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/** The new file. A store that could not be read keeps its entry, and a version
 *  never goes back: stores do not, but a stale cache of one does. */
export function nextFile(published, stores, minimum) {
  const next = {};
  for (const platform of ['ios', 'android']) {
    const was = published?.[platform];
    const now = stores[platform];
    const entry = !now || (was && isOlder(now.latest, was.latest)) ? was : now;
    if (!entry) continue;
    next[platform] = { latest: entry.latest, url: entry.url };
    const floor = minimum[platform];
    if (floor == null) continue;
    if (!VERSION.test(floor)) throw new Error(`app-minimum.json: ${platform} is not a version: ${floor}`);
    next[platform].minimum = floor;
  }
  return next;
}

async function get(url) {
  const answer = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`);
  return answer;
}

async function published() {
  const url = `https://huggingface.co/datasets/${REPO}/resolve/main/${FILE}`;
  const answer = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  // Not there yet: the Hub says 401 for a repo that does not exist.
  if (answer.status === 404 || answer.status === 401) return null;
  if (!answer.ok) throw new Error(`could not read the published file: ${answer.status}`);
  return answer.json();
}

async function publish(text, summary) {
  const token = process.env.HF_TOKEN;
  if (!token) throw new Error('no HF_TOKEN, so nothing was published (docs/development.md)');
  const lines = [
    { key: 'header', value: { summary } },
    { key: 'file', value: { path: FILE, encoding: 'base64', content: Buffer.from(text).toString('base64') } },
  ];
  const answer = await fetch(`https://huggingface.co/api/datasets/${REPO}/commit/main`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-ndjson' },
    body: lines.map((l) => JSON.stringify(l)).join('\n'),
    signal: AbortSignal.timeout(30_000),
  });
  if (!answer.ok) throw new Error(`the Hub refused the file: ${answer.status} ${await answer.text()}`);
}

async function main() {
  const complain = (what, e) => {
    console.log(`::error::${what}: ${e.message}`);
    process.exitCode = 1;
  };
  const stores = {};
  try {
    stores.ios = iosFrom(await (await get(`https://itunes.apple.com/lookup?bundleId=${BUNDLE}`)).json());
  } catch (e) {
    complain('App Store', e);
  }
  try {
    stores.android = androidFrom(await (await get(`${PLAY_URL}&hl=en&gl=US`)).text());
  } catch (e) {
    complain('Google Play', e);
  }
  const minimum = JSON.parse(readFileSync(new URL('./app-minimum.json', import.meta.url), 'utf8'));
  const was = await published();
  const next = nextFile(was, stores, minimum);
  const text = `${JSON.stringify(next, null, 2)}\n`;
  console.log(text);
  // Built the same way, so a change is the only thing that reads differently.
  if (was && `${JSON.stringify(was, null, 2)}\n` === text) return console.log('Already published.');
  if (Object.keys(next).length === 0) return console.log('Nothing to publish.');
  if (!process.argv.includes('--publish')) return console.log('Changed. Not published: no --publish.');
  await publish(text, `ios ${next.ios?.latest ?? '—'}, android ${next.android?.latest ?? '—'}`);
  console.log('Published.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main().catch((e) => {
    console.log(`::error::${e.message}`);
    process.exitCode = 1;
  });
