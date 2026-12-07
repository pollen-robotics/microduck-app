/**
 * Where the person was, kept across the app being killed in the background.
 *
 * iOS ends a backgrounded app whenever it wants the memory, and one whose
 * Bluetooth link has just dropped is an easy pick. Coming back to it from the
 * app switcher, the person is looking at a snapshot of the page they left, and
 * the app starting over on My ducks reads as having forgotten them.
 *
 * **Only a recent place is resumed.** Coming back within minutes is picking up
 * where they left off; opening the app tomorrow, maybe beside another duck, is
 * choosing again, and My ducks is where that is done. The clock starts when
 * the app goes to the background (`stampPlace`), not when the page was opened.
 *
 * Only a robot's pages are kept. Leaving to My ducks or setup forgets it, so
 * the next launch opens where the person last chose to be.
 */

const KEY = 'microduck.place';

/** How long after going to the background a relaunch still resumes. */
export const RESUME_WITHIN_MS = 30 * 60_000;

export type Place = {
  robot: { name: string; address: string };
  page: string;
  trail: string[];
  /** When the person was last on it, in ms since the epoch. */
  at: number;
};

/** The place to resume, if there is one recent enough. */
export function lastPlace(now = Date.now()): Place | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const place = JSON.parse(raw) as Place;
    const valid =
      typeof place?.robot?.address === 'string' &&
      typeof place.page === 'string' &&
      Array.isArray(place.trail) &&
      typeof place.at === 'number';
    return valid && now - place.at >= 0 && now - place.at < RESUME_WITHIN_MS ? place : null;
  } catch {
    return null;
  }
}

export function keepPlace(place: Omit<Place, 'at'>) {
  store({ ...place, at: Date.now() });
}

/** Restart the clock on the kept place: the app is going to the background. */
export function stampPlace() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) store({ ...(JSON.parse(raw) as Place), at: Date.now() });
  } catch {
    // Unreadable: lastPlace will not resume it either.
  }
}

function store(place: Place) {
  try {
    localStorage.setItem(KEY, JSON.stringify(place));
  } catch {
    // Storage full or refused: the app still works, it just starts over.
  }
}

export function forgetPlace() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // As above.
  }
}
