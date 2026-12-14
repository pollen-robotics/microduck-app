/**
 * What else this phone knows about a duck's looks and kit, as its owner said in
 * setup: the sticker pattern on its shell, and whether the accessory pack
 * (rollers, NFC action cards) came with it.
 *
 * **Kept on this phone, like its colour** (`colours.ts`), under the serial and
 * the address both, for the same reason: the robot cannot see its own shell.
 */

import type { DuckKey } from './colours';

export const PATTERNS = ['none', 'flames', 'bolts', 'stars', 'wave', 'quack', 'banana'] as const;
export type Pattern = (typeof PATTERNS)[number];

export const PATTERN_WORDS: Record<Pattern, string> = {
  none: 'None',
  flames: 'Flames',
  bolts: 'Bolts',
  stars: 'Stars',
  wave: 'Wave',
  quack: 'Quack',
  banana: 'Banana',
};

const PATTERN_KEY = 'microduck.patterns';
const PACK_KEY = 'microduck.pack';
const CARDS_KEY = 'microduck.cards';

const keyOf = (duck: DuckKey) => duck.serial || duck.address;

function read(key: string): Record<string, unknown> {
  try {
    const all = JSON.parse(localStorage.getItem(key) ?? '{}');
    return all && typeof all === 'object' ? all : {};
  } catch {
    return {};
  }
}

function write(key: string, duck: DuckKey, value: unknown) {
  try {
    const all = read(key);
    all[keyOf(duck)] = value;
    all[duck.address] = value;
    localStorage.setItem(key, JSON.stringify(all));
  } catch {
    // Not kept: the default comes back next time.
  }
}

function said(key: string, duck: DuckKey): unknown {
  const all = read(key);
  return all[keyOf(duck)] ?? (duck.serial ? all[duck.address] : undefined);
}

const isPattern = (p: unknown): p is Pattern =>
  typeof p === 'string' && (PATTERNS as readonly string[]).includes(p);

/** The pattern said for this duck; a plain shell if never asked. */
export function duckPattern(duck: DuckKey): Pattern {
  const p = said(PATTERN_KEY, duck);
  return isPattern(p) ? p : 'none';
}

export const setDuckPattern = (duck: DuckKey, pattern: Pattern) => write(PATTERN_KEY, duck, pattern);

/** Whether the accessory pack came with this duck, or `null` if never asked. */
export function duckHasPack(duck: DuckKey): boolean | null {
  const p = said(PACK_KEY, duck);
  return typeof p === 'boolean' ? p : null;
}

export const setDuckHasPack = (duck: DuckKey, has: boolean) => write(PACK_KEY, duck, has);

/** Whether the accessory cards were all set up for this duck, on this phone:
 *  the NFC page then makes setting them up again a small thing. */
export const duckCardsReady = (duck: DuckKey) => said(CARDS_KEY, duck) === true;

export const setDuckCardsReady = (duck: DuckKey) => write(CARDS_KEY, duck, true);

/** Where to buy the accessory pack: its page on Pollen's store. */
export const PACK_URL = 'https://store.pollen-robotics.com/products/accessory-pack?variant=58538525294966';
