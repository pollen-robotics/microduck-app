/**
 * Where the person was, kept across the app being killed in the background.
 *
 * iOS ends a backgrounded app whenever it wants the memory, and one whose
 * Bluetooth link has just dropped is an easy pick. Coming back to it from the
 * app switcher, the person is looking at a snapshot of the page they left, and
 * the app starting over on My ducks reads as having forgotten them.
 *
 * Only a robot's pages are kept. Leaving to My ducks or setup forgets it, so
 * the next launch opens where the person last chose to be.
 */

const KEY = 'microduck.place';

export type Place = {
  robot: { name: string; address: string };
  page: string;
  trail: string[];
};

export function lastPlace(): Place | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const place = JSON.parse(raw) as Place;
    return typeof place?.robot?.address === 'string' &&
      typeof place.page === 'string' &&
      Array.isArray(place.trail)
      ? place
      : null;
  } catch {
    return null;
  }
}

export function keepPlace(place: Place) {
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
