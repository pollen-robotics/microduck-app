/**
 * **Is there a newer app in the store?** The app cannot replace itself — the
 * App Store and Google Play do that — so all it does is say so and open its
 * page there (`screens/AppUpdate.tsx`).
 *
 * What is out is read from a small public file rather than from this repo's
 * releases: the repo is private, and a GitHub release exists hours or days
 * before the stores have it. A scheduled job writes the file from the stores'
 * public listings (`scripts/app-release.mjs`), each platform in its own time:
 *
 *     { "ios":     { "latest": "0.12.0", "minimum": "0.10.0", "url": "https://apps.apple.com/…" },
 *       "android": { "latest": "0.12.0", "url": "https://play.google.com/…" } }
 *
 * **Every failure is silence.** The phone may have no internet, only a duck,
 * and a platform may not be in the file yet; neither is worth a word.
 */

const RELEASE_URL =
  'https://huggingface.co/datasets/pollen-robotics/microduck-app-release/resolve/main/latest.json';

const FOUND_KEY = 'microduck.app-release';
const SKIPPED_KEY = 'microduck.app-release-skipped';

/** How long an answer is kept before the file is asked for again. */
export const ASK_EVERY_MS = 24 * 60 * 60_000;
const GIVE_UP_MS = 8_000;

export type Platform = 'ios' | 'android';

export type AppUpdate = {
  version: string;
  /** Its page in the store. */
  url: string;
  store: string;
  /** This app is below the oldest one still supported. */
  required: boolean;
};

/** Which store this phone has, or none: a desktop build has nothing to open. */
export function platformOf(userAgent: string, touchPoints = 0): Platform | null {
  if (/Android/i.test(userAgent)) return 'android';
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'ios';
  // An iPad's webview calls itself a Mac; no Mac has a touch screen.
  if (/Macintosh/.test(userAgent) && touchPoints > 1) return 'ios';
  return null;
}

/** `a` is an older version than `b`. False for anything but `1.2.3`. */
export function isOlder(a: string, b: string): boolean {
  const parts = (v: string) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

/** The stores, by the host of their links. Nothing else is ever opened. */
const STORES: Record<Platform, Record<string, string>> = {
  ios: { 'apps.apple.com': 'App Store', 'testflight.apple.com': 'TestFlight' },
  android: { 'play.google.com': 'Google Play' },
};

function storeOf(platform: Platform, url: string): string | null {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' ? (STORES[platform][hostname] ?? null) : null;
  } catch {
    return null;
  }
}

/** What the file says to somebody on `version`, or nothing to say. */
export function updateFrom(file: unknown, platform: Platform, version: string): AppUpdate | null {
  const entry = (file as Record<string, unknown> | null)?.[platform] as
    | { latest?: unknown; minimum?: unknown; url?: unknown }
    | null
    | undefined;
  if (typeof entry?.latest !== 'string' || typeof entry.url !== 'string') return null;
  const store = storeOf(platform, entry.url);
  if (!store || !isOlder(version, entry.latest)) return null;
  return {
    version: entry.latest,
    url: entry.url,
    store,
    required: typeof entry.minimum === 'string' && isOlder(version, entry.minimum),
  };
}

/** The file, from the last day's answer or the network. */
async function releaseFile(now: number): Promise<unknown> {
  try {
    const kept = JSON.parse(localStorage.getItem(FOUND_KEY) ?? 'null') as { at: number; file: unknown } | null;
    if (kept && now - kept.at >= 0 && now - kept.at < ASK_EVERY_MS) return kept.file;
  } catch {
    // Unreadable: ask again.
  }
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), GIVE_UP_MS);
  try {
    const answer = await fetch(RELEASE_URL, { signal: stop.signal, cache: 'no-cache' });
    if (!answer.ok) return null;
    const file: unknown = await answer.json();
    try {
      localStorage.setItem(FOUND_KEY, JSON.stringify({ at: now, file }));
    } catch {
      // Not kept: it is asked for again next time.
    }
    return file;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The update to tell the person about, if there is one they have not already
 *  said no to. One that is required is said on every launch. */
export async function findAppUpdate(
  platform: Platform,
  version: string,
  now = Date.now(),
): Promise<AppUpdate | null> {
  const update = updateFrom(await releaseFile(now), platform, version);
  if (!update || update.required) return update;
  try {
    if (localStorage.getItem(SKIPPED_KEY) === update.version) return null;
  } catch {
    // Not known to be skipped.
  }
  return update;
}

/** "Not now": quiet until the next version. */
export function skipAppUpdate(version: string) {
  try {
    localStorage.setItem(SKIPPED_KEY, version);
  } catch {
    // Not kept: it is said again next launch.
  }
}
