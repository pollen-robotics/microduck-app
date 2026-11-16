/**
 * The duck's head: the sticker from the app icon and pollen-robotics.com,
 * where the emoji used to be.
 *
 * Two of them, the same head with the beak shut and open (`duck-head-mark`
 * and `duck-head-mark-open` on the site), so the duck can be seen to quack
 * when it does. Decorative — the name beside it says which duck — so it is
 * hidden from screen readers.
 */

import closed from '../assets/duck-head.webp';
import open from '../assets/duck-head-open.webp';

export default function DuckMark({ big, quacking }: { big?: boolean; quacking?: boolean }) {
  return (
    <span className={`duck${big ? ' big' : ''}`} aria-hidden>
      <img src={quacking ? open : closed} alt="" draggable={false} />
    </span>
  );
}
