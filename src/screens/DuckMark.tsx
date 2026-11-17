/**
 * The duck's head: the sticker from the app icon and pollen-robotics.com,
 * where the emoji used to be.
 *
 * Two of them, the same head with the beak shut and open (`duck-head-mark`
 * and `duck-head-mark-open` on the site), so the duck can be seen to quack
 * when it does. Decorative — the name beside it says which duck — so it is
 * hidden from screen readers.
 *
 * **The box is the shut head's, whatever the beak does.** The open head is
 * taller (its beak hangs lower), and sized as the box it pushed everything
 * below it down by a few pixels on every quack. Now the open one is drawn at
 * the shut one's scale and hangs out of the box instead (`App.css`).
 */

import closed from '../assets/duck-head.webp';
import open from '../assets/duck-head-open.webp';

export default function DuckMark({ big, quacking }: { big?: boolean; quacking?: boolean }) {
  return (
    <span className={`duck${big ? ' big' : ''}`} aria-hidden>
      <img
        src={quacking ? open : closed}
        className={quacking ? 'open' : undefined}
        alt=""
        draggable={false}
      />
    </span>
  );
}
