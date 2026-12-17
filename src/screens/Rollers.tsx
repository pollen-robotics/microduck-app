/**
 * **Rollers on, or off**: the popup that says how, shown on the drive page and
 * on the home screen when roller skating is picked (or left). The duck stands
 * still while it is open; the page that opens it stops and restarts it.
 */

import { useRef, useState, type ReactNode } from 'react';
import swapClip from '../assets/drive/roller-swap.mp4';
import swapPoster from '../assets/drive/roller-swap.png';
import unswapClip from '../assets/drive/roller-to-feet.mp4';
import unswapPoster from '../assets/drive/roller-to-feet.png';

/** The popup over the page: put them on (`on`), or take them off. A tap
 *  outside is Cancel. `upright`: laid out for a portrait page. */
export function RollersAsk({
  on,
  upright = false,
  onDone,
  onCancel,
}: {
  on: boolean;
  upright?: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  return (
    <div className={`land-veil${upright ? ' upright' : ''}`} onClick={onCancel}>
      <div className="land-ask how" role="dialog" aria-modal onClick={(e) => e.stopPropagation()}>
        {on ? (
          <SwapHow
            clip={swapClip}
            poster={swapPoster}
            title="Put its rollers on"
            done="They're on"
            warning="For now, on rollers it cannot get back up by itself if it falls."
            onDone={onDone}
            onCancel={onCancel}
          >
            It stands still while you do. Push the latch on top of each foot forward and tip the
            foot off backwards; hook the roller at the back, press the front until it clicks.
            Left and right are not the same.
          </SwapHow>
        ) : (
          <SwapHow
            clip={unswapClip}
            poster={unswapPoster}
            framing="scale(1.2) translate(-3%, 8%)"
            title="Take its rollers off"
            done="They're off"
            warning="There is a left foot and a right foot: put each back on its own side."
            onDone={onDone}
            onCancel={onCancel}
          >
            It stands still while you do. Push the latch on top of each roller forward and tip it
            off backwards; hook the foot at the back, press the front until it clicks.
          </SwapHow>
        )}
      </div>
    </div>
  );
}

/** Why the duck would not switch to or from rollers, in words to act on. A
 *  `btd` older than the route for `robot.setMode` (0.24.x) refuses it as "not
 *  available over Bluetooth", which is a duck to update, not a phone to fix. */
export function modeRefusal(why: string): string {
  return /not available over Bluetooth|robot\.setMode/i.test(why)
    ? 'Rollers need a newer version of the duck’s software. Update it in Settings → Software, then try again.'
    : why;
}

/** When the roller (or the foot) clips in, in either clip: its "Clac!". */
const CLAC_AT = 5.39;

/**
 * **Rollers on, or off, shown as well as said**: a close-up of one ankle,
 * played once in a white circle — the latch pushed forward, the foot (or the
 * roller) tipped off backwards, the other hooked at the back and clipped at
 * the front, "Clac!". Tap it to see it again. The foot-to-roller clip is the
 * accessory pack page's; roller-to-foot was rendered the same way.
 */
function SwapHow({
  clip,
  poster,
  framing = 'scale(1.28) translate(5%, 11%)',
  title,
  done,
  warning,
  children,
  onDone,
  onCancel,
}: {
  clip: string;
  poster: string;
  /** Where the ankle sits in this clip's frame, moved to the circle's middle
   *  and enlarged: measured on the clip, start and end pose. */
  framing?: string;
  title: string;
  done: string;
  warning: string;
  children: ReactNode;
  onDone: () => void;
  onCancel: () => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [clac, setClac] = useState(false);
  const [ended, setEnded] = useState(false);
  function replay() {
    const v = video.current;
    if (!v) return;
    setEnded(false);
    setClac(false);
    v.currentTime = 0;
    void v.play().catch(() => {});
  }
  return (
    <>
      <button className="swap-clip" onClick={replay} aria-label="Play it again">
        <video
          ref={video}
          src={clip}
          poster={poster}
          style={{ transform: framing }}
          autoPlay
          muted
          playsInline
          onTimeUpdate={(e) => setClac(Math.abs(e.currentTarget.currentTime - CLAC_AT) < 0.6)}
          onEnded={() => setEnded(true)}
        />
        {clac && <span className="swap-clac">Clac!</span>}
        {ended && <span className="swap-again">↻ Again</span>}
      </button>
      <div className="swap-side">
        <h2>{title}</h2>
        <p>{children}</p>
        <p className="swap-warn" role="note">
          ⚠ {warning}
        </p>
        <div className="land-ask-row">
          <button className="primary" onClick={onDone}>
            {done}
          </button>
          <button className="quiet" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </>
  );
}
