/**
 * A duck's colour and stickers, kept on the duck (`system.setLooks`, API v78).
 *
 * **The robot's copy wins; this phone's is what is drawn.** Every head in the
 * app reads browser storage (`colours.ts`, `looks.ts`), which also works for a
 * duck that is off or older than v78. What the robot says is copied there on
 * each connect, so a second phone draws the same duck, and the vet book's card
 * does too: the robot puts its looks in the book it shares.
 */

import { LOOKS_SINCE, robotGreeting, setLooks, type SystemInfo } from './api';
import { COLOURS, duckColour, setDuckColour, type DuckColour, type DuckKey } from './colours';
import { PATTERNS, duckPattern, setDuckPattern, type Pattern } from './looks';

/** `say.rs`'s sentence for a call the duck does not know. */
const TOO_OLD = /cannot do this yet/i;

/** Give the robot its looks, if it can keep them. The version alone does not
 *  say: it is one daemon's, and after an update that did not finish another may
 *  still be the old one and refuse the call. That duck is an older duck here. */
async function tellRobot(colour: DuckColour, pattern: Pattern) {
  if (((await robotGreeting())?.api_version ?? 0) < LOOKS_SINCE) return;
  try {
    await setLooks(colour, pattern);
  } catch (e) {
    if (!TOO_OLD.test(String(e))) throw e;
  }
}

/** Save what was picked: on the robot if it can keep it, and on this phone.
 *  Throws, with nothing saved here, if a robot that can keep it did not: this
 *  phone's copy would be overwritten by the robot's on the next connect. */
export async function saveLooks(duck: DuckKey, colour: DuckColour, pattern: Pattern) {
  await tellRobot(colour, pattern);
  setDuckColour(duck, colour);
  setDuckPattern(duck, pattern);
}

/** On connecting: take the robot's looks, or give it this phone's when it has
 *  none, which is how a duck customised before v78 gets to keep its own.
 *  Never throws: a duck drawn in the wrong colour still opens. */
export async function syncLooks(duck: DuckKey, info: SystemInfo) {
  if (info.looks) {
    // A colour or a pattern newer than this app is left as it was here.
    const { colour, pattern } = info.looks;
    if ((COLOURS as readonly string[]).includes(colour)) setDuckColour(duck, colour as DuckColour);
    if ((PATTERNS as readonly string[]).includes(pattern)) setDuckPattern(duck, pattern as Pattern);
    return;
  }
  const colour = duckColour(duck);
  if (!colour) return;
  try {
    await tellRobot(colour, duckPattern(duck));
  } catch {
    // Next connect.
  }
}
