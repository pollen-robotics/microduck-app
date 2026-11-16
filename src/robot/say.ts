/**
 * Errors in the shape the Rust side sends them: a sentence, optionally a blank
 * line and the words it replaced (`src-tauri/src/say.rs`). `ErrorNote` shows
 * the first and keeps the rest behind Details.
 */

/** Mirrors `say::DETAIL`. */
const DETAIL = '\n\n';

/** An error string as its sentence and the details behind it. */
export function splitError(text: string): { sentence: string; detail: string | null } {
  const at = text.indexOf(DETAIL);
  if (at < 0) return { sentence: text, detail: null };
  return { sentence: text.slice(0, at), detail: text.slice(at + DETAIL.length) };
}

/** For errors that start on this side: a sentence, with what was caught kept
 *  as the detail — the same shape the Rust side sends. */
export function withDetail(sentence: string, caught: unknown): string {
  const detail = String(caught ?? '').trim();
  return detail ? `${sentence}${DETAIL}${detail}` : sentence;
}
