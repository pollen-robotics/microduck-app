/**
 * This phone's own choices about what it shows. Browser storage, so a
 * private window or cleared data just means the defaults.
 */

const SING_KEY = 'show-sing';

/**
 * **Sing is hidden unless asked for.** The theremin is off by default on the
 * robot (`[theremin] enabled`), so on most ducks the tile only ever answered
 * "the theremin is off by default". Shown from ⚙ for whoever turned it on.
 */
export function showSing(): boolean {
  try {
    return localStorage.getItem(SING_KEY) === '1';
  } catch {
    return false;
  }
}

export function setShowSing(on: boolean): void {
  try {
    if (on) localStorage.setItem(SING_KEY, '1');
    else localStorage.removeItem(SING_KEY);
  } catch {
    // Not kept: the default comes back next time, which is the safe one.
  }
}
