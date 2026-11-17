/**
 * The duck's photos, watched while a duck is open: one list for the whole app.
 *
 * **Why the app asks rather than the duck telling it.** A service has no way
 * to speak first to a phone over BLE: the link carries calls and their
 * answers, and a stream (`robot.subscribe`) is exactly what `btd` refuses on a
 * radio this narrow. `photo.list` is a few hundred bytes, so asking for it
 * every few seconds while somebody has the app open costs nothing, and a photo
 * shows up within one ask of being taken, on any page.
 *
 * **One list, owned by `App`**, read by the status tile, the arrival banner
 * and the gallery. Three pollers would each have to work out what is new, and
 * would get it wrong differently.
 *
 * **What is new** is two things, and they are kept apart:
 * - `arrived`: photos that appeared while the app was watching — the banner,
 *   which is the "your duck just took a photo" moment;
 * - `unseen`: photos newer than the newest one the gallery has shown on this
 *   phone, kept across launches — the count on the tile, which is how photos
 *   taken while the app was shut come to someone's attention.
 * A photo's name is the duck's local time it was taken, so names sort by time
 * and "newer" is a string comparison.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { photoList, type Photo } from './api';

/** How often to ask while a page other than the gallery is showing. */
const WATCH_MS = 8000;
/** And while the gallery is showing, where a new photo should land at once. */
const GALLERY_MS = 4000;
/** After a failed ask: a link that is reconnecting, or a duck that cannot. */
const BACKOFF_MS = 30000;

/** The duck's software predates photos — not a failure to keep reporting. */
const TOO_OLD = /cannot do this yet/i;

const seenKey = (duck: string) => `photos-seen:${duck}`;

function readSeen(duck: string): string | null {
  try {
    return localStorage.getItem(seenKey(duck));
  } catch {
    return null;
  }
}

export type PhotoWatch = {
  /** Newest first; `null` until the duck has answered once. */
  photos: Photo[] | null;
  /** The duck answered that it cannot list photos: it needs an update. */
  tooOld: boolean;
  /** The last failure, in words, while there is one. */
  error: string | null;
  /** Taken while the app was watching, and not yet looked at. */
  arrived: Photo[];
  /** Newer than anything the gallery has shown on this phone. */
  unseen: number;
  /** The gallery showed these: none of them is new any more. */
  markSeen: () => void;
  /** The banner was dismissed. */
  dismissArrived: () => void;
  /** Ask now, as after a delete. */
  refresh: () => Promise<void>;
};

export function usePhotoWatch(duck: string, active: boolean, inGallery: boolean): PhotoWatch {
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [tooOld, setTooOld] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [arrived, setArrived] = useState<Photo[]>([]);
  const [seen, setSeen] = useState<string | null>(() => readSeen(duck));
  /** The names the last answer had, to tell what arrived since. `null` until
   *  the first answer, which is a baseline: what was already there did not
   *  just arrive. */
  const known = useRef<Set<string> | null>(null);
  const failed = useRef(false);

  // A different duck is a different list, and a different "seen".
  useEffect(() => {
    known.current = null;
    setPhotos(null);
    setArrived([]);
    setTooOld(false);
    setError(null);
    setSeen(readSeen(duck));
  }, [duck]);

  const ask = useCallback(async () => {
    try {
      const { photos: now } = await photoList();
      failed.current = false;
      setError(null);
      setTooOld(false);
      const before = known.current;
      known.current = new Set(now.map((p) => p.name));
      if (before) {
        const fresh = now.filter((p) => !before.has(p.name));
        if (fresh.length > 0) setArrived((a) => [...fresh, ...a]);
      }
      // A photo deleted — here or by another phone — is no longer arriving.
      setArrived((a) => {
        const still = a.filter((p) => known.current!.has(p.name));
        return still.length === a.length ? a : still;
      });
      // The same answer keeps the same list, so a gallery reading it does not
      // start its preview fetches over every few seconds.
      setPhotos((was) => (was && same(was, now) ? was : now));
    } catch (e) {
      failed.current = true;
      const text = String(e);
      if (TOO_OLD.test(text)) setTooOld(true);
      else setError(text);
    }
  }, []);

  // A duck too old to list photos is still asked, slowly: updating it from
  // the Software page should bring the gallery without reopening the app.
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      if (!document.hidden) await ask();
      if (stopped) return;
      timer = window.setTimeout(
        tick,
        failed.current ? BACKOFF_MS : inGallery ? GALLERY_MS : WATCH_MS,
      );
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [active, inGallery, ask]);

  const markSeen = useCallback(() => {
    const newest = photos?.[0]?.name;
    setArrived([]);
    if (!newest) return;
    setSeen(newest);
    try {
      localStorage.setItem(seenKey(duck), newest);
    } catch {
      // A phone that will not keep it shows the count again next launch.
    }
  }, [photos, duck]);

  const unseen = photos ? photos.filter((p) => seen === null || p.name > seen).length : 0;

  return {
    photos,
    tooOld,
    error,
    arrived,
    unseen,
    markSeen,
    dismissArrived: useCallback(() => setArrived([]), []),
    refresh: ask,
  };
}

function same(a: Photo[], b: Photo[]): boolean {
  return (
    a.length === b.length &&
    a.every((p, i) => p.name === b[i].name && p.bytes === b[i].bytes)
  );
}

/** When a photo was taken, as somebody would say it. */
export function takenAt(photo: Photo): string {
  // The name is the duck's own clock, which is what the person was living by
  // when the photo was taken; the file time is the same instant in UTC.
  const m = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})/.exec(photo.name);
  const when = m
    ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
    : new Date(photo.taken_s * 1000);
  if (when.getFullYear() < 2000) return 'before the duck knew the time';
  const today = new Date();
  const time = when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (when.toDateString() === today.toDateString()) return `today, ${time}`;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (when.toDateString() === yesterday.toDateString()) return `yesterday, ${time}`;
  return `${when.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
}
