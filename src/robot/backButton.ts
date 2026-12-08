/**
 * **Android's back — the button or the swipe from the edge — goes back a
 * page**, as the app's own Back does, rather than closing the app.
 *
 * Tauri hands the press to the page once something listens for it
 * (`onBackButtonPress`), and then it does nothing on its own. So each screen
 * that has a way back says what it is with [`useBack`], and the press runs
 * the one that is in front:
 *
 * - **the highest `layer` wins** — 0 for the app's pages (`App.tsx`), 1 for
 *   steps inside one (the setup's), 2 for what is open over them (the camera,
 *   a question). React runs a child's effects before its parent's, so the
 *   order they registered in cannot say which is in front; the layer does.
 * - among the same layer, the one that registered last.
 *
 * With none — My ducks, the first page — the app closes, as it did before.
 */

import { useEffect, useRef } from 'react';
import { exit, onBackButtonPress } from '@tauri-apps/api/app';

type Entry = { layer: number; run: () => void };

const entries: Entry[] = [];

function front(): Entry | undefined {
  let best: Entry | undefined;
  for (const e of entries) if (!best || e.layer >= best.layer) best = e;
  return best;
}

let listening = false;

/** Listen for the press, once, for the life of the app. Off Android the
 *  handler is never called; outside Tauri (the browser preview) there is
 *  nothing to listen to. */
export function listenForBack() {
  if (listening || !('__TAURI_INTERNALS__' in window)) return;
  listening = true;
  onBackButtonPress(() => {
    const top = front();
    if (top) top.run();
    else void exit(0);
  }).catch(() => {
    listening = false;
  });
}

/** While mounted, Android's back does `run` (`null`: this screen has none). */
export function useBack(run: (() => void) | null, layer = 0) {
  const latest = useRef(run);
  latest.current = run;
  const on = run !== null;
  useEffect(() => {
    if (!on) return;
    const entry: Entry = { layer, run: () => latest.current?.() };
    entries.push(entry);
    return () => {
      const i = entries.indexOf(entry);
      if (i >= 0) entries.splice(i, 1);
    };
  }, [on, layer]);
}

// In development, `__androidBack()` in the console presses it, so the browser
// preview can walk back the way a phone would.
if (import.meta.env.DEV)
  (window as unknown as { __androidBack: () => string }).__androidBack = () => {
    const top = front();
    top?.run();
    return top ? `layer ${top.layer}` : 'would close the app';
  };
