/**
 * What a robot may be called.
 *
 * The robot keeps almost anything (`configd` only drops control characters),
 * but the name goes into a Bluetooth advertisement, scan lists, logs and
 * reports. Emoji, accents and look-alike punctuation cost several bytes each in
 * an advertisement that has few, and render differently from one phone to the
 * next. So the app only offers plain ASCII: letters, digits, spaces, and
 * `-` `_` `'`.
 */

/** The robot truncates to this many characters (`configd`'s `MAX_NAME`). */
export const NAME_MAX = 24;

/** Said under the field when something typed was left out. */
export const NAME_RULE = "Letters, numbers, spaces, - _ and ' only.";

const ALLOWED = /[A-Za-z0-9 _'-]/;

/**
 * Keep the characters a name may hold, in order, and say whether anything was
 * dropped. The curly apostrophe iOS types by itself becomes a straight one
 * rather than vanishing; runs of spaces become one. Not trimmed: the person is
 * still typing, and a trailing space is about to become a word break.
 */
export function cleanName(typed: string): { name: string; dropped: boolean } {
  let dropped = false;
  let name = '';
  for (const raw of typed.replace(/[‘’]/g, "'")) {
    if (!ALLOWED.test(raw)) {
      dropped = true;
      continue;
    }
    if (raw === ' ' && name.endsWith(' ')) continue;
    name += raw;
  }
  if (name.length > NAME_MAX) {
    name = name.slice(0, NAME_MAX);
    dropped = true;
  }
  return { name, dropped };
}

/** Whether a name, as it will be sent (trimmed), is one the app allows. */
export function isGoodName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && cleanName(trimmed).name === trimmed;
}
