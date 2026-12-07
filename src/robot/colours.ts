/**
 * The colour of each duck's shell, as its owner said in setup.
 *
 * **Kept on this phone, not on the robot.** It only picks which head the app
 * draws, and the robot has no colour sensor to tell it otherwise. Browser
 * storage, under the serial (the durable handle) and the Bluetooth address
 * both: a duck heard nearby but not yet known (forgotten, say, and back to be
 * set up again) has only its address to be looked up by. A duck never asked,
 * or a phone whose data was cleared, gets the original orange sticker.
 */

export const COLOURS = ['cream', 'sky', 'lavender', 'graphite'] as const;
export type DuckColour = (typeof COLOURS)[number];

export const COLOUR_WORDS: Record<DuckColour, string> = {
  cream: 'Cream',
  sky: 'Sky',
  lavender: 'Lavender',
  graphite: 'Graphite',
};

const KEY = 'microduck.colours';

/** How a duck is looked up: its serial, else its address. */
export type DuckKey = { serial?: string | null; address: string };
const keyOf = (duck: DuckKey) => duck.serial || duck.address;

function read(): Record<string, string> {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return all && typeof all === 'object' ? all : {};
  } catch {
    return {};
  }
}

const isColour = (c: unknown): c is DuckColour =>
  typeof c === 'string' && (COLOURS as readonly string[]).includes(c);

/** The colour said for this duck, or `null` if it was never asked. */
export function duckColour(duck: DuckKey): DuckColour | null {
  const all = read();
  const said = all[keyOf(duck)] ?? (duck.serial ? all[duck.address] : undefined);
  return isColour(said) ? said : null;
}

export function setDuckColour(duck: DuckKey, colour: DuckColour): void {
  try {
    const all = read();
    all[keyOf(duck)] = colour;
    all[duck.address] = colour;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Not kept: the duck is drawn with the default head, which is still a duck.
  }
}
